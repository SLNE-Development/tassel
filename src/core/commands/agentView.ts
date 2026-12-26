// Agent tools that look at the scene: contact sheets with several cameras / frames, highlights and group
// labels (extensions of view.screenshot), the survey (aerial grid + every group from two sides) and
// "which objects are in this picture" (view.visible_objects).
import { z } from 'zod';
import { animatedState, cameraAt, DEFAULT_FPS, MAX_KEY_FRAME } from '../animation';
import { describeBounds, objectWorldBounds, unionBounds, worldBounds, type Bounds } from '../bounds';
import { emitAgentEvent } from '../agent/events';
import { RayScene, visibleObjects } from '../agent/rays';
import { aerialShots, chunk, fitContactSheet, gridContactSheet, groupShots, MAX_CONTACT_TILES, projectToRect, type ContactSheet, type SurveyShot } from '../agent/sheet';
import type { AgentToolsService, ComposeTile, SheetAnnotation } from '../agent/service';
import { objectsInGroup } from '../groups';
import { initModifiers } from '../modifiers/evaluate';
import { pictureCamera } from '../playhead';
import { REFS_HINT, resolveGroupId, resolveObjectIds } from '../refs';
import { activeDoc } from '../state';
import { shadings, viewPresets, type DocState, type ScreenshotCamera, type ScreenshotOptions, type ScreenshotView, type ViewDocument, type ViewportService } from '../types';
import { defineCommand, vec3, type CommandContext } from './registry';

const num = z.number().finite();

function viewport(ctx: CommandContext): ViewportService {
  if (!ctx.services.viewport) throw new Error('The 3D viewport is not ready yet');
  return ctx.services.viewport;
}

function agent(ctx: CommandContext): AgentToolsService {
  if (!ctx.services.agent) throw new Error('Contact sheets need the desktop editor (the agent tools service is not available)');
  return ctx.services.agent;
}

function viewDoc(ctx: CommandContext): ViewDocument {
  const doc = activeDoc(ctx.get());
  return { id: doc.id, state: doc.state };
}

async function settledState(ctx: CommandContext): Promise<DocState> {
  const state = activeDoc(ctx.get()).state;
  if (state.order.some((id) => state.objects[id].modifiers.some((m) => m.type === 'boolean' && m.enabled))) await initModifiers().catch(() => {});
  return activeDoc(ctx.get()).state;
}

const cameraSchema = z.object({ position: vec3, target: vec3, fov: z.number().min(5).max(120).optional() });

function checkPng(path: string) {
  if (!/\.png$/i.test(path)) throw new Error(`saveTo must be a path ending in .png, not "${path.slice(0, 120)}"`);
}

/** Joins a folder and a file name with the folder's own separator. */
function joinPath(folder: string, name: string): string {
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return folder.replace(/[\\/]+$/, '') + separator + name;
}

// ---------------------------------------------------------------------------------------------------------
// view.screenshot extensions

/** Parameters view.screenshot gets from here (spread into its schema). */
export const screenshotExtensionParams = {
  frames: z
    .array(num.min(0).max(MAX_KEY_FRAME))
    .min(1)
    .max(MAX_CONTACT_TILES)
    .optional()
    .describe('Several animation frames on one contact sheet (combined with "views": every view at every frame, frames first). Replaces "frame".'),
  labels: z.array(z.string().max(200)).max(MAX_CONTACT_TILES).optional().describe('Captions of the pictures on the sheet, in order (default: view name and frame).'),
  columns: z.number().int().min(1).max(MAX_CONTACT_TILES).optional().describe('Columns of the contact sheet (default: as square as possible).'),
  saveTo: z.string().min(1).optional().describe('Absolute path of a .png file: the picture is written there instead of being returned (the result has "path").'),
  highlight: z.array(z.string()).max(10000).optional().describe(`Objects drawn highlighted (accent outline and edges, as a selection) in this picture only: ${REFS_HINT}.`),
  annotate: z.boolean().optional().describe('Write the group names into the picture, at the top of each group (or the names of the highlighted objects when there are no groups).'),
};

/** Whether a view.screenshot call needs the contact-sheet path of this module. */
export function wantsContactSheet(p: { frames?: unknown; labels?: unknown; saveTo?: unknown; highlight?: unknown; annotate?: unknown; columns?: unknown }): boolean {
  return p.frames !== undefined || p.labels !== undefined || p.saveTo !== undefined || p.highlight !== undefined || p.annotate === true || p.columns !== undefined;
}

export const SCREENSHOT_EXTENSIONS_HINT =
  ' CONTACT SHEETS: "frames" puts several animation frames on one sheet (with "views": each view at each frame) - up to 36 pictures; "labels" captions them, "columns" sets the grid. ' +
  '"highlight" marks objects in the picture, "annotate": true writes the group names into it, "saveTo": "C:/.../sheet.png" writes the PNG to disk and returns { path, ... } instead of the image (use it for many pictures). ' +
  'Each picture of such a sheet is rendered on its own; the result lists per picture its label, frame, camera and rect.';

type ShotParams = {
  width: number;
  height: number;
  view?: (typeof viewPresets)[number] | 'current';
  camera?: ScreenshotCamera;
  views?: ScreenshotView[];
  fit: boolean | string[];
  hideIds?: string[];
  onlyIds?: string[];
  shading?: (typeof shadings)[number];
  xray: boolean;
  frame?: number;
  useAnimationCamera?: boolean;
} & { frames?: number[]; labels?: string[]; columns?: number; saveTo?: string; highlight?: string[]; annotate?: boolean };

/** Group names (or highlighted object names) written into one picture. */
function annotations(state: DocState, camera: ScreenshotCamera, rect: ComposeTile['image'], highlighted: readonly string[]): SheetAnnotation[] {
  const labels: { name: string; bounds: Bounds | null }[] = [];
  const topGroups = state.groupOrder.filter((id) => state.groups[id].parentId === null);
  if (topGroups.length > 0) {
    for (const id of topGroups) labels.push({ name: state.groups[id].name, bounds: worldBounds(state, objectsInGroup(state, id).filter((o) => state.objects[o].visible)) });
  } else {
    for (const id of highlighted) labels.push({ name: state.objects[id].name, bounds: objectWorldBounds(state, id) });
  }
  const out: SheetAnnotation[] = [];
  for (const { name, bounds } of labels) {
    if (!bounds) continue;
    const c = describeBounds(bounds).center;
    const at = projectToRect([c[0], bounds.max[1], c[2]], camera, rect);
    if (at) out.push({ x: Math.round(at.x), y: Math.round(at.y), text: name });
    if (out.length >= 80) break;
  }
  return out;
}

/** The view.screenshot path for contact sheets, labels, highlights, annotations and saveTo. */
export async function contactSheetScreenshot(ctx: CommandContext, p: ShotParams) {
  const service = agent(ctx);
  if (p.saveTo) checkPng(p.saveTo);
  const doc = viewDoc(ctx);
  const base = doc.state;
  const refs = (list: readonly string[] | undefined) => (list ? resolveObjectIds(base, list) : undefined);
  const highlight = refs(p.highlight);
  const views: { name: string; view: ScreenshotView }[] = p.views?.length
    ? p.views.map((v, i) => ({ name: typeof v === 'string' ? v : `camera ${i + 1}`, view: v }))
    : p.camera
      ? [{ name: 'camera', view: p.camera }]
      : [{ name: p.view ?? 'current', view: p.view ?? 'current' }];
  const explicitView = p.view !== undefined || p.camera !== undefined || p.views !== undefined;
  const frames: (number | undefined)[] = p.frames ?? [p.frame];
  const count = frames.length * views.length;
  if (count > MAX_CONTACT_TILES) throw new Error(`${frames.length} frames x ${views.length} views are ${count} pictures; a contact sheet holds at most ${MAX_CONTACT_TILES}`);
  if (p.labels && p.labels.length !== count) throw new Error(`"labels" has ${p.labels.length} entries, but the sheet has ${count} pictures`);
  const single = count === 1 && !p.labels;
  const sheet: ContactSheet = single
    ? { width: p.width, height: p.height, columns: 1, rows: 1, labelHeight: 0, fontSize: 12, tiles: [{ tile: { x: 0, y: 0, width: p.width, height: p.height }, image: { x: 0, y: 0, width: p.width, height: p.height } }] }
    : fitContactSheet(count, p.width, p.height, p.columns);
  const fps = base.animation?.fps ?? DEFAULT_FPS;
  const tiles: ComposeTile[] = [];
  const info: Record<string, unknown>[] = [];
  let backend = 'webgl2';
  let index = 0;
  for (const frame of frames) {
    const animated = pictureCamera(base.animation, frame, p.useAnimationCamera, explicitView);
    let state = frame !== undefined ? animatedState(base, frame) : base;
    if (highlight) state = { ...state, selection: highlight, activeId: null, edit: null };
    for (const { name, view } of views) {
      const { tile, image } = sheet.tiles[index];
      const opts: ScreenshotOptions = {
        width: image.width,
        height: image.height,
        view: typeof view === 'string' ? view : 'current',
        ...(animated ? { camera: animated } : typeof view === 'string' ? {} : { camera: view }),
        fit: typeof p.fit === 'boolean' ? p.fit : p.fit.length === 0 || resolveObjectIds(base, p.fit),
        hideIds: refs(p.hideIds),
        onlyIds: refs(p.onlyIds),
        shading: p.shading,
        xray: p.xray,
        offscreen: true,
      };
      const shot = await viewport(ctx).screenshot(opts, { id: doc.id, state });
      backend = shot.backend;
      const v = shot.views[0];
      const camera: ScreenshotCamera = { position: v.cameraPosition, target: v.cameraTarget, fov: v.fov };
      const label = p.labels?.[index] ?? (frame !== undefined ? `${name} | frame ${frame}` : name);
      tiles.push({ base64: shot.base64, tile, image, label: single ? '' : label, annotations: p.annotate ? annotations(state, camera, image, highlight ?? []) : undefined });
      info.push({ label, ...(frame !== undefined ? { frame, time: Math.round((frame / fps) * 1e6) / 1e6 } : {}), camera, direction: v.direction, imageRight: v.imageRight, imageUp: v.imageUp, rect: image });
      index++;
    }
  }
  const png = await service.composeSheet({ width: sheet.width, height: sheet.height, labelHeight: sheet.labelHeight, fontSize: sheet.fontSize, tiles });
  const result = { width: sheet.width, height: sheet.height, columns: sheet.columns, rows: sheet.rows, pictures: info, backend };
  if (p.saveTo) {
    await service.writePng(p.saveTo, png);
    return { path: p.saveTo, ...result };
  }
  return { image: { mimeType: 'image/png', base64: png }, ...result };
}

// ---------------------------------------------------------------------------------------------------------
// view.survey

const areaSchema = z.object({ min: z.tuple([num, num]), max: z.tuple([num, num]) });

/** Renders shots into one or more sheets; returns the PNGs. */
async function renderSheets(ctx: CommandContext, doc: ViewDocument, shots: SurveyShot[], tileWidth: number, tileHeight: number, perSheet: number, columns: number | undefined, annotate: boolean, shading: (typeof shadings)[number] | undefined) {
  const service = agent(ctx);
  const sheets: { base64: string; width: number; height: number; labels: string[] }[] = [];
  for (const part of chunk(shots, perSheet)) {
    const sheet = gridContactSheet(part.length, tileWidth, tileHeight, columns);
    const tiles: ComposeTile[] = [];
    for (let i = 0; i < part.length; i++) {
      const shot = part[i];
      const { tile, image } = sheet.tiles[i];
      const groupIds = shot.groupId ? objectsInGroup(doc.state, shot.groupId) : null;
      const state = groupIds ? { ...doc.state, selection: groupIds, activeId: null, edit: null } : { ...doc.state, selection: [], activeId: null, edit: null };
      const picture = await viewport(ctx).screenshot(
        { width: image.width, height: image.height, view: 'current', camera: shot.camera, fit: false, shading, xray: false, offscreen: true },
        { id: doc.id, state },
      );
      tiles.push({ base64: picture.base64, tile, image, label: shot.label, annotations: annotate ? annotations(state, shot.camera, image, []) : undefined });
    }
    const base64 = await service.composeSheet({ width: sheet.width, height: sheet.height, labelHeight: sheet.labelHeight, fontSize: sheet.fontSize, tiles });
    sheets.push({ base64, width: sheet.width, height: sheet.height, labels: part.map((s) => s.label) });
  }
  return sheets;
}

export const agentViewCommands = [
  defineCommand({
    id: 'view.survey',
    title: 'Überblick aufnehmen',
    description:
      'Survey a large scene in one call instead of hundreds of screenshots: an AERIAL GRID (one picture per `cell` x `cell` meter square of `area`, taken from `height` meters above the ground looking north, i.e. toward -Z, at `angle` degrees below the horizon; 90 = straight down) ' +
      'and, with perGroup (default true), EVERY top-level group (or the groups in `groupIds`) from two sides (south-east and north-west, groupAngle = 35 degrees from above; in a dense scene a camera may end up inside a neighbouring building - raise groupAngle then) with the group highlighted. Pictures are captioned (grid cells "A1", "B1", ... = column from west to east, row from north to south, with the cell centre [x, z]; groups by name and side) and put on contact sheets of up to `perSheet` pictures. ' +
      '`area` { min: [x, z], max: [x, z] } defaults to the ground area of all visible objects; `cell` defaults to a quarter of its larger side; `height` to 1.5 x cell; groundY to the bottom of the scene. "annotate" writes group names into the pictures. ' +
      'With `saveTo` (a folder) the sheets are written there as survey-aerial-N.png and survey-groups-N.png and the result lists the paths; without it the first sheet is returned as the image and the others are only shown in the editor\'s gallery. The user sees all sheets in the gallery either way. Changes nothing.',
    params: z.object({
      area: areaSchema.optional(),
      cell: z.number().positive().optional(),
      height: z.number().positive().optional(),
      angle: z.number().min(5).max(90).default(60),
      groundY: num.optional(),
      perGroup: z.boolean().default(true),
      groupAngle: z.number().min(0).max(89).default(35).describe('Degrees from above of the two group views.'),
      aerial: z.boolean().default(true).describe('Include the aerial grid.'),
      groupIds: z.array(z.string()).max(1000).optional().describe('Groups (ids or names) to show; default: every top-level group that holds visible objects.'),
      tileWidth: z.number().int().min(96).max(2048).default(480),
      tileHeight: z.number().int().min(96).max(2048).default(360),
      perSheet: z.number().int().min(1).max(MAX_CONTACT_TILES).default(16),
      columns: z.number().int().min(1).max(MAX_CONTACT_TILES).optional(),
      shading: z.enum(shadings).optional(),
      annotate: z.boolean().default(false),
      saveTo: z.string().min(1).optional().describe('Folder to write the sheets into (absolute path).'),
    }),
    history: false,
    async run(ctx, p) {
      const state = await settledState(ctx);
      const doc: ViewDocument = { id: activeDoc(ctx.get()).id, state };
      const visible = state.order.filter((id) => state.objects[id].visible);
      const scene = worldBounds(state, visible);
      if (!scene) throw new Error('There is nothing visible to survey');
      const aspect = p.tileWidth / p.tileHeight;
      const shots: { aerial: SurveyShot[]; groups: SurveyShot[] } = { aerial: [], groups: [] };
      if (p.aerial) {
        const area = p.area ?? { min: [scene.min[0], scene.min[2]] as [number, number], max: [scene.max[0], scene.max[2]] as [number, number] };
        const cell = p.cell ?? Math.max(1, Math.max(area.max[0] - area.min[0], area.max[1] - area.min[1]) / 4);
        const cells = Math.ceil((area.max[0] - area.min[0]) / cell) * Math.ceil((area.max[1] - area.min[1]) / cell);
        if (cells > 400) throw new Error(`The area holds ${cells} cells of ${cell} m; at most 400 are surveyed in one call. Use a larger cell or a smaller area.`);
        shots.aerial = aerialShots(area, cell, p.height ?? cell * 1.5, p.angle, p.groundY ?? scene.min[1], aspect);
      }
      if (p.perGroup) {
        const ids = p.groupIds ? p.groupIds.map((g) => resolveGroupId(state, g)) : state.groupOrder.filter((id) => state.groups[id].parentId === null);
        for (const id of ids) {
          const bounds = unionBounds(objectsInGroup(state, id).filter((o) => state.objects[o].visible).map((o) => objectWorldBounds(state, o)));
          if (bounds) shots.groups.push(...groupShots(state.groups[id].name, id, bounds, p.groupAngle, aspect));
        }
        if (shots.groups.length > 400) throw new Error(`${shots.groups.length / 2} groups are too many for one call (at most 200); pass groupIds.`);
      }
      if (shots.aerial.length + shots.groups.length === 0) throw new Error('Nothing to survey: no aerial grid and no groups');
      const aerialSheets = await renderSheets(ctx, doc, shots.aerial, p.tileWidth, p.tileHeight, p.perSheet, p.columns, p.annotate, p.shading);
      const groupSheets = await renderSheets(ctx, doc, shots.groups, p.tileWidth, p.tileHeight, p.perSheet, p.columns, p.annotate, p.shading);
      const named = [...aerialSheets.map((s, i) => ({ ...s, file: `survey-aerial-${i + 1}.png`, kind: 'aerial' })), ...groupSheets.map((s, i) => ({ ...s, file: `survey-groups-${i + 1}.png`, kind: 'groups' }))];
      const paths: string[] = [];
      if (p.saveTo) {
        for (const sheet of named) {
          const path = joinPath(p.saveTo, sheet.file);
          await agent(ctx).writePng(path, sheet.base64);
          paths.push(path);
        }
      }
      emitAgentEvent({ type: 'gallery', title: 'Survey', images: named.map((s, i) => ({ label: s.file, base64: s.base64, ...(paths[i] ? { path: paths[i] } : {}) })) });
      const sheets = named.map((s, i) => ({ kind: s.kind, file: s.file, ...(paths[i] ? { path: paths[i] } : {}), width: s.width, height: s.height, pictures: s.labels }));
      const summary = {
        sheets,
        aerial: shots.aerial.map((s) => ({ label: s.label, cell: s.cell, camera: s.camera })),
        groups: shots.groups.map((s) => ({ label: s.label, groupId: s.groupId, camera: s.camera })),
      };
      if (p.saveTo || named.length === 0) return summary;
      return { image: { mimeType: 'image/png', base64: named[0].base64 }, ...summary, note: named.length > 1 ? `${named.length} sheets were made; only the first is returned here. Pass saveTo to get all of them as files.` : undefined };
    },
  }),

  defineCommand({
    id: 'view.visible_objects',
    title: 'Sichtbare Objekte ermitteln',
    description:
      'Which objects can be seen in a picture, and how much of it each one covers - e.g. "which tree is still in the shot at frame 240?". ' +
      'The camera is `camera` { position, target, fov? }, else with `frame` the animated camera at that frame (useAnimationCamera, as in view_screenshot), else the document\'s current camera. Objects are evaluated at `frame` (animated positions and visibility). ' +
      'The picture (aspect width / height, default 1080 x 1920) is sampled with `columns` rays per row (default 120; more is finer and slower); each ray counts for the nearest visible object it hits, so hidden and fully covered objects do not count. Rays see full faces: cut-out and see-through areas of a material cover what is behind them. ' +
      'Returns { camera, frame?, samples, background (share of rays that hit nothing), objects: [{ id, name, groupId, share (0..1 of the picture), pixels (share x width x height) }] } sorted by share, at most `limit`, only objects with share >= minShare. Changes nothing.',
    params: z.object({
      camera: cameraSchema.optional(),
      frame: num.min(0).max(MAX_KEY_FRAME).optional(),
      useAnimationCamera: z.boolean().optional(),
      width: z.number().int().min(16).max(8192).default(1080),
      height: z.number().int().min(16).max(8192).default(1920),
      columns: z.number().int().min(8).max(400).default(120),
      minShare: z.number().min(0).max(1).default(0),
      limit: z.number().int().min(1).max(5000).default(500),
    }),
    history: false,
    async run(ctx, p) {
      const base = await settledState(ctx);
      const doc = activeDoc(ctx.get());
      const state = p.frame !== undefined ? animatedState(base, p.frame) : base;
      const animated = pictureCamera(base.animation, p.frame, p.useAnimationCamera, p.camera !== undefined);
      const fov = ctx.get().preferences.fieldOfView;
      const current = ctx.services.viewport?.getCamera({ id: doc.id, state: base });
      const camera: ScreenshotCamera | null = p.camera ?? animated ?? (current ? { ...current, fov } : null);
      if (!camera) throw new Error('No camera: give "camera" (the viewport is not ready to tell its own)');
      const rows = Math.max(4, Math.round((p.columns * p.height) / p.width));
      const scene = new RayScene(state, state.order.filter((id) => state.objects[id].visible));
      const seen = visibleObjects(scene, { ...camera, fov: camera.fov ?? fov }, p.columns, rows);
      const pixels = p.width * p.height;
      const objects = seen.objects
        .filter((o) => o.share >= p.minShare)
        .slice(0, p.limit)
        .map((o) => ({ id: o.id, name: state.objects[o.id].name, groupId: state.objects[o.id].groupId, share: Math.round(o.share * 1e5) / 1e5, pixels: Math.round(o.share * pixels) }));
      return {
        camera: { position: camera.position, target: camera.target, fov: camera.fov ?? fov },
        ...(p.frame !== undefined ? { frame: p.frame, animationCamera: animated !== null, cameraKeys: cameraAt(base.animation, p.frame) !== null } : {}),
        samples: seen.samples,
        background: Math.round((seen.background / seen.samples) * 1e5) / 1e5,
        total: seen.objects.length,
        objects,
      };
    },
  }),
];
