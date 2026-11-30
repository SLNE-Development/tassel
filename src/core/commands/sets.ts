// set.*: sets (sub-scenes in their own files) - creating them, their parameters and outputs, including them
// in other documents by reference, set shots, rendering a set on its own, and the zoom chain.
import { z } from 'zod';
import { DEFAULT_CAMERA_FOV, defaultAnimation, replaceRange } from '../animation';
import { FREE_ONLY, SET_ONLY, docFormat } from '../formats';
import { parseProject } from '../project';
import { REFS_HINT, resolveObjectId, resolveObjectIds } from '../refs';
import { renderCameraSchema } from '../render';
import { setFrameState, setInclusions } from '../sets/compose';
import { makeObject, objectNames, withObjects } from '../sets/docEdit';
import { EARTH_SET_PATH } from '../sets/earth';
import { setKey, setLibrary, setNameFromPath } from '../sets/library';
import { resolveParams, unknownParams } from '../sets/params';
import { defaultSetSettings, metaSchema, paramValueSchema, paramValuesSchema } from '../sets/schema';
import { earthSetState } from '../sets/earth';
import { planZoomChain, resolveAnchor, setExtentMeters, type ZoomStepInfo } from '../sets/zoomChain';
import { setParamTypes, setRuleActions, setTransitions, type SetParamValue, type SetSettings, type SetShot, type ZoomChain } from '../sets/types';
import { activeDoc, addDoc, createDoc, emptyDocState, newId, own, uniqueName } from '../state';
import type { AppState, DocState, SceneObject, Vec3 } from '../types';
import { defineCommand, docState, runCommand, updateDocState, type CommandContext } from './registry';
import { renderCommands } from './render';

const finiteVec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

export const SET_PATH_HINT =
  'A set is named by the absolute path of its .tessel file (saved from a document of format "set"), by the name of a set that is already loaded or open in a tab, or "Erde" / "builtin:erde" for the built-in globe.';

/** The set's settings of the active document; throws if it is not a set. */
function settingsOf(state: DocState): SetSettings {
  return state.set ?? defaultSetSettings;
}

function updateSet(ctx: CommandContext, change: (settings: SetSettings) => SetSettings): SetSettings {
  let next: SetSettings = settingsOf(docState(ctx));
  updateDocState(ctx, (s) => {
    next = change(settingsOf(s));
    return { ...s, set: next };
  });
  return next;
}

/**
 * The path a set reference stands for: a path as given; "Erde"/"earth" the built-in globe; otherwise the
 * name of a loaded set or of an open, saved set document.
 */
export function resolveSetPath(app: AppState, ref: string): string {
  const text = ref.trim();
  const lower = text.toLowerCase();
  if (lower.startsWith('builtin:')) return lower;
  if (lower === 'erde' || lower === 'earth') return EARTH_SET_PATH;
  if (/\.tessel$/i.test(text) || /[\\/]/.test(text)) return text;
  const loaded = setLibrary.list().find((s) => s.name.toLowerCase() === lower || setNameFromPath(s.path).toLowerCase() === lower);
  if (loaded) return loaded.path;
  const doc = Object.values(app.docs).find((d) => d.filePath && docFormat(d.state) === 'set' && d.name.toLowerCase() === lower);
  if (doc?.filePath) return doc.filePath;
  const known = [...setLibrary.list().map((s) => s.name), ...Object.values(app.docs).filter((d) => d.filePath && docFormat(d.state) === 'set').map((d) => d.name), 'Erde'];
  throw new Error(`Unknown set "${ref}". ${SET_PATH_HINT} Known sets: ${[...new Set(known)].join(', ')}.`);
}

/** Loads a set: from an open tab with that file if there is one (its saved state is what counts), else from disk. */
async function loadSet(app: AppState, ref: string) {
  const path = resolveSetPath(app, ref);
  const open = Object.values(app.docs).find((d) => d.filePath && setKey(d.filePath) === setKey(path) && !d.dirty);
  if (open && !setLibrary.get(path)) return setLibrary.put(path, open.name, open.state);
  return setLibrary.load(path);
}

function outputs(settings: SetSettings) {
  return {
    unitMeters: settings.unitMeters,
    params: settings.params,
    cameras: settings.cameras,
    anchors: settings.anchors,
    clips: settings.clips,
    rules: settings.rules,
    ...(settings.map ? { map: { center: settings.map.center, style: settings.map.style, regions: Object.keys(settings.map.regions) } } : {}),
  };
}

const setRefParam = z.string().min(1).describe(SET_PATH_HINT);

/** Frames everything in a document that was just opened, so the user does not start inside a globe. */
function frameNew(ctx: CommandContext, id: string, state: DocState): void {
  try {
    ctx.services.viewport?.frame([], { id, state });
  } catch {
    // Framing is a convenience; the document is open either way.
  }
}

/** A new set document's state. */
export function newSetState(preset: 'empty' | 'map' | 'earth', unitMeters?: number): DocState {
  if (preset === 'earth') return earthSetState();
  const settings: SetSettings = { ...defaultSetSettings, unitMeters: unitMeters ?? (preset === 'map' ? 1000 : 1) };
  return { ...emptyDocState, format: 'set', set: preset === 'map' ? { ...settings, map: { center: [0, 0], style: 'lowpoly', regions: {} } } : settings };
}

export const setCommands = [
  defineCommand({
    id: 'set.new',
    title: 'Neues Set',
    description:
      'Create a new SET document in a new tab: a scene with its own coordinate system, sky, sun and ground (its render settings: render_set_settings) and timeline, saved as its own .tessel file and included in other documents by reference (set_insert) or shown by set shots (set_shot_add, zoom_chain). ' +
      'preset "empty" (1 unit = 1 m), "map" (a geo set, 1 unit = 1 km by default; build it with map_import_geojson) or "earth" (a low-poly globe in space, 1 unit = 100 km). Save it with file_save to use it elsewhere. Returns { id, name, format }.',
    params: z.object({
      name: z.string().min(1).default('Set'),
      preset: z.enum(['empty', 'map', 'earth']).default('empty'),
      unitMeters: z.number().positive().finite().optional().describe('Real metres per scene unit (zoom chains use it). Default: 1 (map: 1000).'),
      activate: z.boolean().default(true).describe('false: open the tab in the background (then pass its id as documentId).'),
    }),
    run(ctx, p) {
      const name = uniqueName(Object.values(ctx.get().docs).map((d) => d.name), p.name);
      const doc = createDoc(name, newSetState(p.preset, p.unitMeters));
      ctx.set((app) => {
        const next = addDoc(app, doc);
        return p.activate ? next : { ...next, activeDocId: app.activeDocId };
      });
      if (doc.state.order.length > 0) frameNew(ctx, doc.id, doc.state);
      return { id: doc.id, name, format: 'set', active: p.activate };
    },
  }),

  defineCommand({
    id: 'set.insert',
    title: 'Set einfügen',
    description:
      'Include a set in the document BY REFERENCE (not a copy): adds one object that stands for the set\'s whole content, placed by position/rotation/scale, with parameter values for this inclusion. The viewport, screenshots, renders and videos show the set\'s content (with the set\'s own animation); when the set file is saved again every document that includes it shows the new version. ' +
      SET_PATH_HINT +
      ' Returns { id, name, path, params (resolved, with defaults) }. Edit the set itself with set_open.',
    params: z.object({
      path: setRefParam,
      name: z.string().min(1).optional().describe('Name of the inclusion object. Default: the set name.'),
      params: paramValuesSchema.optional().describe('Parameter values for this inclusion, e.g. { "gerodeteRegionen": ["Sauerland"], "markierung": "Paragrafingen" }.'),
      position: finiteVec3.default([0, 0, 0]),
      rotation: finiteVec3.default([0, 0, 0]),
      scale: z.union([z.number().positive(), finiteVec3]).default(1),
      frameOffset: z.number().int().optional().describe("Shift of the set's own animation: it shows frame (document frame - frameOffset)."),
    }),
    formats: FREE_ONLY,
    async run(ctx, p) {
      const set = await loadSet(ctx.get(), p.path);
      const settings = settingsOf(set.state);
      const unknown = Object.keys(p.params ?? {}).filter((name) => !settings.params.some((d) => d.name === name));
      const state = docState(ctx);
      const scale: Vec3 = typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : p.scale;
      const obj = makeObject(objectNames(state), p.name ?? set.name, { positions: [], faces: [] }, {
        transform: { position: p.position, rotation: p.rotation, scale },
        setRef: { path: set.path, params: p.params ?? {}, ...(p.frameOffset !== undefined ? { frameOffset: p.frameOffset } : {}) },
      });
      updateDocState(ctx, (s) => ({ ...withObjects(s, [obj]), selection: [obj.id], activeId: obj.id, edit: null }));
      return {
        id: obj.id,
        name: obj.name,
        path: set.path,
        params: resolveParams(settings.params, p.params),
        ...(unknown.length > 0 ? { warnings: [`The set declares no parameter ${unknown.map((n) => `"${n}"`).join(', ')}; declared: ${settings.params.map((d) => d.name).join(', ') || 'none'}`] } : {}),
      };
    },
  }),

  defineCommand({
    id: 'set.set_params',
    title: 'Set-Parameter ändern',
    description: 'Change the parameter values of a set inclusion (an object made by set_insert). By default the given values are merged into the current ones; replace: true sets exactly these. A value of null removes it (back to the set default).',
    params: z.object({
      id: z.string().describe('The inclusion object (id or name).'),
      params: z.record(z.string(), paramValueSchema.nullable()),
      replace: z.boolean().default(false),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const state = docState(ctx);
      const id = resolveObjectId(state, p.id);
      const obj = state.objects[id];
      if (!obj.setRef) throw new Error(`"${obj.name}" is not a set inclusion`);
      const merged: Record<string, SetParamValue> = p.replace ? {} : { ...obj.setRef.params };
      for (const [name, value] of Object.entries(p.params)) {
        if (value === null) delete merged[name];
        else merged[name] = value;
      }
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, [id]: { ...s.objects[id], setRef: { ...obj.setRef!, params: merged } } } }));
      const loaded = setLibrary.get(obj.setRef.path);
      return { id, params: loaded ? resolveParams(settingsOf(loaded.state).params, merged) : merged };
    },
  }),

  defineCommand({
    id: 'set.open',
    title: 'Set öffnen',
    description:
      "Open a set for editing in its own tab (or switch to its tab if it is open): the set of an inclusion (id) or a set file (path). The user sees a breadcrumb back to the document it was opened from. Saving it (file_save) updates every document that includes it. Returns { id, name, path }.",
    params: z.object({
      id: z.string().optional().describe('A set inclusion object (id or name) of the active document.'),
      path: setRefParam.optional(),
      activate: z.boolean().default(true),
    }),
    async run(ctx, p) {
      const app = ctx.get();
      const from = activeDoc(app);
      let path: string;
      if (p.id) {
        const obj = from.state.objects[resolveObjectId(from.state, p.id)];
        if (!obj.setRef) throw new Error(`"${obj.name}" is not a set inclusion`);
        path = obj.setRef.path;
      } else if (p.path) path = resolveSetPath(app, p.path);
      else throw new Error('Give "id" (an inclusion) or "path" (a set file)');
      const open = Object.values(app.docs).find((d) => d.filePath && setKey(d.filePath) === setKey(path));
      if (open) {
        if (open.id !== from.id) setLibrary.openedFrom.set(open.id, from.id);
        if (p.activate) ctx.set((a) => ({ ...a, activeDocId: open.id }));
        return { id: open.id, name: open.name, path };
      }
      let name: string;
      let state: DocState;
      let filePath: string | null = path;
      if (path.startsWith('builtin:')) {
        // A built-in set opens as a new, unsaved set document (a copy to change and save).
        const loaded = setLibrary.get(path);
        if (!loaded) throw new Error(`Unknown built-in set "${path}"`);
        name = loaded.name;
        state = loaded.state;
        filePath = null;
      } else {
        const reader = setLibrary.reader;
        if (!reader) throw new Error('Set files can only be opened in the desktop app');
        const project = parseProject(await reader(path));
        name = setNameFromPath(path);
        state = project.state;
      }
      const doc = createDoc(uniqueName(Object.values(ctx.get().docs).map((d) => d.name), name), state, filePath);
      setLibrary.openedFrom.set(doc.id, from.id);
      ctx.set((a) => {
        const next = addDoc(a, doc);
        return p.activate ? next : { ...next, activeDocId: a.activeDocId };
      });
      frameNew(ctx, doc.id, state);
      return { id: doc.id, name: doc.name, path };
    },
  }),

  defineCommand({
    id: 'set.reload',
    title: 'Sets neu laden',
    description: 'Read the files of the loaded sets again (all, or the one given) so that documents including them show what is on disk now. This also happens by itself when a set is saved in Tessel and when the window gets the focus. Returns the paths that changed.',
    params: z.object({ path: setRefParam.optional() }),
    history: false,
    async run(ctx, p) {
      if (p.path) {
        const path = resolveSetPath(ctx.get(), p.path);
        const before = setLibrary.get(path)?.state;
        const after = await setLibrary.load(path, true);
        return { changed: after.state !== before ? [path] : [] };
      }
      return { changed: await setLibrary.reloadAll() };
    },
  }),

  defineCommand({
    id: 'set.list',
    title: 'Sets auflisten',
    description:
      'List the sets Tessel knows: loaded set files (name, path, parameter names, load error if the last reload failed), the built-in sets, the open set documents, and in the active document its set inclusions (id, name, path, params) and set shots.',
    params: z.object({}),
    history: false,
    run(ctx) {
      const app = ctx.get();
      const state = docState(ctx);
      return {
        loaded: setLibrary.list().map((s) => ({ name: s.name, path: s.path, params: settingsOf(s.state).params.map((d) => d.name), objectCount: s.state.order.length, ...(setLibrary.failure(s.path) ? { error: setLibrary.failure(s.path) } : {}) })),
        builtin: setLibrary.builtinNames().map((n) => `builtin:${n}`),
        openSetDocuments: Object.values(app.docs)
          .filter((d) => docFormat(d.state) === 'set')
          .map((d) => ({ id: d.id, name: d.name, filePath: d.filePath, dirty: d.dirty })),
        inclusions: setInclusions(state).map((o) => ({ id: o.id, name: o.name, path: o.setRef!.path, params: o.setRef!.params, position: o.transform.position })),
        shots: state.setShots ?? [],
      };
    },
  }),

  defineCommand({
    id: 'set.list_outputs',
    title: 'Set-Ausgänge auflisten',
    description: "The outputs and parameters of a set: named cameras, anchor points, animation clips, declared parameters, parameter rules, unit and (for maps) regions. Without path: the active document, which must be a set.",
    params: z.object({ path: setRefParam.optional() }),
    history: false,
    async run(ctx, p) {
      if (p.path) {
        const set = await loadSet(ctx.get(), p.path);
        return { path: set.path, name: set.name, ...outputs(settingsOf(set.state)) };
      }
      const state = docState(ctx);
      if (docFormat(state) !== 'set') throw new Error('The active document is not a set; give "path"');
      return outputs(settingsOf(state));
    },
  }),

  defineCommand({
    id: 'set.add_camera',
    title: 'Set-Kamera hinzufügen',
    description: "Add (or replace by name) a named camera of the set: an output other documents can cut to. Without position/target the viewport's current camera of this document is used.",
    params: z.object({
      name: z.string().min(1),
      position: finiteVec3.optional(),
      target: finiteVec3.optional(),
      fov: z.number().min(5).max(120).default(DEFAULT_CAMERA_FOV),
    }),
    formats: SET_ONLY,
    run(ctx, p) {
      let position = p.position;
      let target = p.target;
      if (!position || !target) {
        const view = ctx.services.viewport?.getCamera({ id: activeDoc(ctx.get()).id, state: docState(ctx) });
        if (!view) throw new Error('Give position and target (no viewport to take the camera from)');
        position ??= view.position;
        target ??= view.target;
      }
      const camera = { name: p.name, position, target, fov: p.fov };
      updateSet(ctx, (s) => ({ ...s, cameras: [...s.cameras.filter((c) => c.name !== p.name), camera] }));
      return camera;
    },
  }),

  defineCommand({
    id: 'set.add_anchor',
    title: 'Ankerpunkt hinzufügen',
    description: 'Add (or replace by name) a named anchor point of the set: where zoom chains zoom in and where other documents put things. Give a position, or an object (id or name) whose origin it takes. "up" is the direction a camera backs away along (default +Y).',
    params: z.object({
      name: z.string().min(1),
      position: finiteVec3.optional(),
      objectId: z.string().optional(),
      up: finiteVec3.optional(),
    }),
    formats: SET_ONLY,
    run(ctx, p) {
      const state = docState(ctx);
      const position = p.position ?? (p.objectId ? state.objects[resolveObjectId(state, p.objectId)].transform.position : undefined);
      if (!position) throw new Error('Give "position" or "objectId"');
      const anchor = { name: p.name, position, ...(p.up ? { up: p.up } : {}) };
      updateSet(ctx, (s) => ({ ...s, anchors: [...s.anchors.filter((a) => a.name !== p.name), anchor] }));
      return anchor;
    },
  }),

  defineCommand({
    id: 'set.add_clip',
    title: 'Animations-Clip hinzufügen',
    description: "Add (or replace by name) a named clip of the set's own animation: a frame range other documents can play.",
    params: z.object({ name: z.string().min(1), from: z.number().int().min(0), to: z.number().int().min(0) }).refine((p) => p.to >= p.from, { message: '"to" must not be before "from"', path: ['to'] }),
    formats: SET_ONLY,
    run(ctx, p) {
      const clip = { name: p.name, from: p.from, to: p.to };
      updateSet(ctx, (s) => ({ ...s, clips: [...s.clips.filter((c) => c.name !== p.name), clip] }));
      return clip;
    },
  }),

  defineCommand({
    id: 'set.remove_output',
    title: 'Set-Ausgang entfernen',
    description: 'Remove a named camera, anchor or clip of the set.',
    params: z.object({ kind: z.enum(['camera', 'anchor', 'clip']), name: z.string() }),
    formats: SET_ONLY,
    run(ctx, p) {
      const key = p.kind === 'camera' ? 'cameras' : p.kind === 'anchor' ? 'anchors' : 'clips';
      const before = settingsOf(docState(ctx))[key].length;
      const next = updateSet(ctx, (s) => ({ ...s, [key]: (s[key] as readonly { name: string }[]).filter((o) => o.name !== p.name) }));
      return { removed: before !== next[key].length };
    },
  }),

  defineCommand({
    id: 'set.define_param',
    title: 'Set-Parameter festlegen',
    description:
      'Declare (or replace by name) a parameter of the set, which every inclusion can set (set_insert params, set_set_params). Objects react through meta conditions (set_set_meta: showIf / hideIf / colorIf+color / raiseIf+raise) or set rules (set_add_rule). ' +
      'CONDITIONS: clauses joined with && and ||; a clause is "param" (truthy), "!param", "param == value", "param != value", "param > 3" (also <, >=, <=), or "param has value" (a list parameter contains it). A value "$key" is the object\'s own meta.key, e.g. hideIf: "gerodeteRegionen has $region".',
    params: z.object({
      name: z.string().min(1).regex(/^[^\s=!<>&|$]+$/, 'no spaces or operators in parameter names'),
      type: z.enum(setParamTypes),
      default: paramValueSchema.optional().describe('Default value; by type: "" / 0 / false / [].'),
      description: z.string().optional(),
    }),
    formats: SET_ONLY,
    run(ctx, p) {
      const value = p.default ?? (p.type === 'string' ? '' : p.type === 'number' ? 0 : p.type === 'boolean' ? false : []);
      const def = { name: p.name, type: p.type, default: value, ...(p.description ? { description: p.description } : {}) };
      updateSet(ctx, (s) => ({ ...s, params: [...s.params.filter((d) => d.name !== p.name), def] }));
      return def;
    },
  }),

  defineCommand({
    id: 'set.remove_param',
    title: 'Set-Parameter entfernen',
    description: 'Remove a declared parameter of the set (conditions that use it then see it as unset).',
    params: z.object({ name: z.string() }),
    formats: SET_ONLY,
    run(ctx, p) {
      updateSet(ctx, (s) => ({ ...s, params: s.params.filter((d) => d.name !== p.name) }));
      return { ok: true };
    },
  }),

  defineCommand({
    id: 'set.add_rule',
    title: 'Parameter-Regel hinzufügen',
    description:
      'Add a parameter rule to the set: when the condition holds (see set_define_param for the syntax), apply the action to every object matched by ids (' +
      REFS_HINT +
      ') and/or meta (all given keys equal): show, hide, color (value "#rrggbb") or raise (value in set units). Rules are applied in order after the per-object meta conditions. Returns { index, warnings? }.',
    params: z.object({
      when: z.string().min(1),
      ids: z.array(z.string()).optional(),
      meta: metaSchema.optional(),
      action: z.enum(setRuleActions),
      value: z.union([z.string(), z.number().finite()]).optional(),
    }),
    formats: SET_ONLY,
    run(ctx, p) {
      if (!p.ids?.length && !p.meta) throw new Error('Give "ids" and/or "meta" to say which objects the rule applies to');
      if (p.action === 'color' && !(typeof p.value === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.value))) throw new Error('A color rule needs value "#rrggbb"');
      if (p.action === 'raise' && typeof p.value !== 'number') throw new Error('A raise rule needs a numeric value');
      const rule = { when: p.when, action: p.action, ...(p.ids ? { ids: p.ids } : {}), ...(p.meta ? { meta: p.meta } : {}), ...(p.value !== undefined ? { value: p.value } : {}) };
      const next = updateSet(ctx, (s) => ({ ...s, rules: [...s.rules, rule] }));
      const unknown = unknownParams(p.when, next.params);
      return { index: next.rules.length - 1, ...(unknown.length > 0 ? { warnings: [`Not declared parameters: ${unknown.join(', ')}`] } : {}) };
    },
  }),

  defineCommand({
    id: 'set.remove_rule',
    title: 'Parameter-Regel entfernen',
    description: 'Remove the set rule at this index (set_list_outputs lists them).',
    params: z.object({ index: z.number().int().min(0) }),
    formats: SET_ONLY,
    run(ctx, p) {
      const rules = settingsOf(docState(ctx)).rules;
      if (p.index >= rules.length) throw new Error(`There is no rule ${p.index}; the set has ${rules.length}`);
      updateSet(ctx, (s) => ({ ...s, rules: s.rules.filter((_, i) => i !== p.index) }));
      return { ok: true };
    },
  }),

  defineCommand({
    id: 'set.set_meta',
    title: 'Metadaten setzen',
    description:
      `Set metadata keys on objects (${REFS_HINT}): free-form tags such as { kind: "tree", region: "Sauerland" }, and the parameter reactions of a set: showIf, hideIf, colorIf + color, raiseIf + raise (see set_define_param). A value of null removes the key; replace: true replaces all keys.`,
    params: z.object({
      ids: z.array(z.string()).min(1),
      meta: z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()]).nullable()),
      replace: z.boolean().default(false),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const ids = resolveObjectIds(state, p.ids);
      updateDocState(ctx, (s) => {
        const objects = { ...s.objects };
        for (const id of ids) {
          const meta: Record<string, string | number | boolean> = p.replace ? {} : { ...(s.objects[id].meta ?? {}) };
          for (const [key, value] of Object.entries(p.meta)) {
            if (value === null) delete meta[key];
            else meta[key] = value;
          }
          const { meta: _old, ...rest } = s.objects[id];
          objects[id] = Object.keys(meta).length > 0 ? { ...rest, meta } : rest;
        }
        return { ...s, objects };
      });
      return { count: ids.length };
    },
  }),

  defineCommand({
    id: 'set.set_settings',
    title: 'Set-Einstellungen',
    description: "Change a set's settings: unitMeters (real metres per scene unit; zoom chains use it). Sky, sun and ground are the render settings (render_set_settings).",
    params: z.object({ unitMeters: z.number().positive().finite().optional() }),
    formats: SET_ONLY,
    run(ctx, p) {
      return updateSet(ctx, (s) => ({ ...s, ...(p.unitMeters !== undefined ? { unitMeters: p.unitMeters } : {}) }));
    },
  }),

  defineCommand({
    id: 'set.shot_add',
    title: 'Set-Shot hinzufügen',
    description:
      "Show another set for a stretch of the document's timeline (frames from..to): the picture then shows that set with ITS OWN sky, sun and ground, through the document's camera keys, which during the shot are read in the set's coordinates (set_list_outputs gives its cameras and anchors). This is how a shot cuts from set \"Stadt\" into set \"Karte NRW\". " +
      SET_PATH_HINT +
      ' The viewport shows shots in camera view (timeline camera toggle); screenshots/renders/videos at a frame always show them. Returns the shot.',
    params: z.object({
      from: z.number().int().min(0),
      to: z.number().int().min(0),
      path: setRefParam,
      params: paramValuesSchema.optional(),
      setFrame: z.number().int().min(0).optional().describe("Frame of the set's own animation at the start of the shot. Default 0."),
      transition: z.enum(setTransitions).default('cut'),
      cameraName: z.string().optional().describe("Also key the document's camera to this named camera of the set for the whole shot."),
    }).refine((p) => p.to >= p.from, { message: '"to" must not be before "from"', path: ['to'] }),
    formats: FREE_ONLY,
    async run(ctx, p) {
      const set = await loadSet(ctx.get(), p.path);
      const shot: SetShot = { id: newId(), from: p.from, to: p.to, path: set.path, params: p.params ?? {}, transition: p.transition, ...(p.setFrame !== undefined ? { setFrame: p.setFrame } : {}) };
      const camera = p.cameraName ? settingsOf(set.state).cameras.find((c) => c.name.toLowerCase() === p.cameraName!.toLowerCase()) : undefined;
      if (p.cameraName && !camera) throw new Error(`The set "${set.name}" has no camera "${p.cameraName}"; it has: ${settingsOf(set.state).cameras.map((c) => c.name).join(', ') || 'none'}`);
      updateDocState(ctx, (s) => {
        let animation = s.animation ?? defaultAnimation();
        if (animation.frameCount <= p.to) animation = { ...animation, frameCount: p.to + 1 };
        if (camera) {
          const keys = [p.from, p.to].map((frame, i) => ({ frame, position: camera.position, target: camera.target, fov: camera.fov, interpolation: i === 0 ? ('linear' as const) : ('step' as const) }));
          animation = { ...animation, camera: replaceRange(animation.camera, p.from, p.to, p.to > p.from ? keys : keys.slice(0, 1)) };
        }
        return { ...s, animation, setShots: [...(s.setShots ?? []), shot].sort((a, b) => a.from - b.from) };
      });
      return shot;
    },
  }),

  defineCommand({
    id: 'set.shot_remove',
    title: 'Set-Shot entfernen',
    description: 'Remove a set shot (id from set_list).',
    params: z.object({ id: z.string() }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const shots = docState(ctx).setShots ?? [];
      if (!shots.some((s) => s.id === p.id)) throw new Error(`No set shot "${p.id}"`);
      updateDocState(ctx, (s) => {
        const rest = (s.setShots ?? []).filter((shot) => shot.id !== p.id);
        return { ...s, setShots: rest.length > 0 ? rest : undefined };
      });
      return { ok: true };
    },
  }),

  defineCommand({
    id: 'set.render_frame',
    title: 'Set-Bild rendern',
    description:
      "Render one picture of a set on its own at a frame of its own timeline, with parameter values, through a camera (explicit, or a named camera of the set; default its first camera, else framed from the front-top): quality \"viewport\" (editor look, fast) or \"render\" (path traced with the SET's render settings: its own sky, sun and ground). This is the service other document types use for shots that point at a set. Returns an image.",
    params: z.object({
      path: setRefParam,
      frame: z.number().min(0).default(0),
      params: paramValuesSchema.optional(),
      camera: renderCameraSchema.optional(),
      cameraName: z.string().optional(),
      width: z.number().int().min(16).max(4096).default(1280),
      height: z.number().int().min(16).max(4096).default(720),
      quality: z.enum(['viewport', 'render']).default('viewport'),
      samples: z.number().int().min(1).max(100000).optional(),
      maxSeconds: z.number().min(1).max(600).optional(),
    }),
    history: false,
    concurrent: true,
    async run(ctx, p) {
      const set = await loadSet(ctx.get(), p.path);
      const state = setFrameState(set.path, p.frame, p.params);
      if (!state) throw new Error(`The set "${p.path}" is not loaded`);
      const settings = settingsOf(set.state);
      const named = p.cameraName ? settings.cameras.find((c) => c.name.toLowerCase() === p.cameraName!.toLowerCase()) : settings.cameras[0];
      if (p.cameraName && !named) throw new Error(`The set has no camera "${p.cameraName}"; it has: ${settings.cameras.map((c) => c.name).join(', ') || 'none'}`);
      const camera = p.camera ?? (named ? { position: named.position, target: named.target, fov: named.fov } : undefined);
      return renderSetPicture(ctx, set.name, state, camera, p);
    },
  }),

  defineCommand({
    id: 'zoom.chain',
    title: 'Zoom-Kette',
    description:
      'A zoom chain: one camera move out through several scales, each a set (e.g. steps [{ set: "Stadt", anchor: "Eiche" }, { set: "Karte NRW", anchor: "Paragrafingen" }, { set: "Karte Deutschland" }, { set: "Erde" }]). ' +
      "The camera's altitude above the anchor grows exponentially (eased) from startAltitude to endAltitude (real metres; sets convert with their unitMeters); each step is shown while the altitude is below its `until` (default: 1.2 x the set's size). " +
      'Writes one camera key per frame from `from` for `duration` seconds and one set shot per step (replacing those of the previous chain in this document). An anchor is a set anchor, a map region, a set camera (its target) or an object name; default the set centre. ' +
      'LIMITATION: the switch between two sets is a hard cut at matching scale (anchor centred, same real ground size), not a cross-fade. dryRun: only return the plan. Returns { frames, switches: [{ frame, from, to, altitude }], shots, altitudes }.',
    params: z.object({
      steps: z.array(z.object({ set: z.string().min(1), anchor: z.string().optional(), until: z.number().positive().optional().describe('Altitude in metres where the chain leaves this step.') })).min(1).max(12),
      from: z.number().int().min(0).default(0),
      duration: z.number().positive().max(600).default(8),
      startAltitude: z.number().positive().default(4).describe('Camera height above the first anchor at the start, metres.'),
      endAltitude: z.number().positive().optional().describe("At the end, metres. Default: 2.5 x the last set's size."),
      tilt: z.number().min(0).max(80).default(25).describe('Camera angle away from straight down, degrees.'),
      dryRun: z.boolean().default(false),
    }),
    formats: FREE_ONLY,
    async run(ctx, p) {
      const app = ctx.get();
      const infos: ZoomStepInfo[] = [];
      for (const [i, step] of p.steps.entries()) {
        const set = await loadSet(app, step.set);
        const anchor = resolveAnchor(set.state, step.anchor);
        if (!anchor) throw new Error(`Zoom chain step ${i + 1}: the set "${set.name}" has no anchor, region, camera or object "${step.anchor}" (anchors: ${settingsOf(set.state).anchors.map((a) => a.name).join(', ') || 'none'})`);
        infos.push({ path: set.path, unitMeters: settingsOf(set.state).unitMeters, anchor: anchor.position, up: anchor.up, extentMeters: setExtentMeters(set.state) });
      }
      const fps = docState(ctx).animation?.fps ?? defaultAnimation().fps;
      const chain: Omit<ZoomChain, 'shotIds'> = { steps: p.steps, from: p.from, duration: p.duration, startAltitude: p.startAltitude, tilt: p.tilt, ...(p.endAltitude !== undefined ? { endAltitude: p.endAltitude } : {}) };
      const plan = planZoomChain(chain, fps, infos);
      const last = plan.keys[plan.keys.length - 1].frame;
      const summary = { frames: plan.keys.length, fromFrame: p.from, toFrame: last, switches: plan.switches, shots: plan.shots.map((s) => ({ from: s.from, to: s.to, path: s.path })), altitudes: plan.altitudes.map(Math.round) };
      if (p.dryRun) return summary;
      const shots: SetShot[] = plan.shots.map((s) => ({ ...s, id: newId() }));
      updateDocState(ctx, (s) => {
        const previous = new Set(s.zoomChain?.shotIds ?? []);
        let animation = s.animation ?? defaultAnimation();
        if (animation.frameCount <= last) animation = { ...animation, frameCount: last + 1 };
        animation = { ...animation, camera: replaceRange(animation.camera, p.from, last, plan.keys) };
        const kept = (s.setShots ?? []).filter((shot) => !previous.has(shot.id));
        return { ...s, animation, setShots: [...kept, ...shots].sort((a, b) => a.from - b.from), zoomChain: { ...chain, shotIds: shots.map((x) => x.id) } };
      });
      return summary;
    },
  }),
];

/** A picture of a composed set state: through the viewport off-screen, or path traced with the set's own settings. */
async function renderSetPicture(
  ctx: CommandContext,
  name: string,
  state: DocState,
  camera: { position: Vec3; target: Vec3; fov?: number } | undefined,
  p: { width: number; height: number; quality: 'viewport' | 'render'; samples?: number; maxSeconds?: number },
) {
  const id = `set-preview-${setKey(name)}`;
  if (p.quality === 'viewport') {
    const viewport = ctx.services.viewport;
    if (!viewport) throw new Error('The 3D viewport is not ready yet');
    const { base64, ...info } = await viewport.screenshot({ width: p.width, height: p.height, view: 'iso', fit: camera ? false : true, offscreen: true, ...(camera ? { camera } : {}) }, { id, state });
    return { image: { mimeType: 'image/png', base64 }, ...info };
  }
  // The path tracer renders the active document of a context: pin one to a document that is this set.
  const renderImage = renderCommands.find((c) => c.id === 'render.image')!;
  const doc = { ...createDoc(name, state), id };
  const app = { ...addDoc(ctx.get(), doc) };
  const pinned: CommandContext = { services: ctx.services, get: () => app, set: () => { throw new Error('render.image must not change the document'); } };
  return runCommand(renderImage, pinned, {
    width: p.width,
    height: p.height,
    ...(p.samples !== undefined ? { samples: p.samples } : {}),
    ...(p.maxSeconds !== undefined ? { maxSeconds: p.maxSeconds } : {}),
    ...(camera ? { camera, fit: false } : { view: 'iso', fit: true }),
  });
}

/** The inclusion object of a composed id or an inclusion's own id (UI helper). */
export function inclusionOf(state: DocState, id: string): SceneObject | undefined {
  const obj = own(state.objects, id);
  return obj?.setRef ? obj : undefined;
}
