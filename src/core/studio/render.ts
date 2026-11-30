// Pictures of an episode: the shot's scene rendered through the shot's camera (off-screen, with the viewport's
// sequence service), the overlays painted over it. Scenes are referenced by file path (a set or any .tessel)
// or by the name of an open document and loaded once per render.
import { cameraAt, defaultAnimation } from '../animation';
import { sceneAt } from '../sets/compose';
import type { CommandContext } from '../commands/registry';
import { docFormat } from '../formats';
import { parseProject } from '../project';
import type { DocState, ScreenshotCamera, ShotSequence } from '../types';
import { readSeriesFormat, sceneTimeAt, shotAt, shotCameraAt, type ResolvedEpisode, type ResolvedShot } from './episode';
import { overlayItems } from './overlays';
import type { StudioService } from './service';
import type { Episode, SeriesFormat, ShotCamera } from './types';

const normalizePath = (path: string) => path.replace(/\\/g, '/').toLowerCase();

export function studioService(ctx: CommandContext): StudioService {
  const service = ctx.services.studio;
  if (!service) throw new Error('File access and picture composition are not available here (desktop app only)');
  return service;
}

/** An open document that a scene or format reference names: by its file path, else by its tab name. */
function openDocFor(ctx: CommandContext, ref: string) {
  const docs = Object.values(ctx.get().docs);
  const wanted = normalizePath(ref);
  return docs.find((d) => d.filePath !== null && normalizePath(d.filePath) === wanted) ?? docs.find((d) => d.name === ref) ?? null;
}

/** Scenes read from disk for previews, by path; renders always read the files again. */
const fileScenes = new Map<string, DocState>();

/** Forgets the scenes previews read from disk (they are read again on the next preview). */
export function clearSceneCache(): void {
  fileScenes.clear();
}

/**
 * The state of a scene: the open document (with its unsaved changes) or the file read from disk. With
 * `cached`, a file read before is not read again (for previews).
 */
export async function loadScene(ctx: CommandContext, ref: string, cached = false): Promise<DocState> {
  const open = openDocFor(ctx, ref);
  let state: DocState;
  if (open) state = open.state;
  else if (cached && fileScenes.has(ref)) state = fileScenes.get(ref)!;
  else {
    const service = ctx.services.studio;
    if (!service) throw new Error(`Scene "${ref}" is not an open document, and files cannot be read here`);
    let text: string;
    try {
      text = await service.readText(ref);
    } catch (error) {
      throw new Error(`Scene "${ref}" could not be read: ${error instanceof Error ? error.message : String(error)}. Give the path of a .tessel file or the name of an open document.`);
    }
    state = parseProject(text).state;
    fileScenes.set(ref, state);
  }
  const format = docFormat(state);
  if (format === 'episode' || format === 'series' || format === 'storyboard' || format === 'minecraft_item') {
    throw new Error(`"${ref}" is a ${format} document, not a scene: a shot needs a set or another 3D document`);
  }
  return { ...state, selection: [], activeId: null, edit: null };
}

/** The series format of an episode: the open format document, the file, or the cached copy. Notes problems in `warnings`. */
export async function loadFormat(ctx: CommandContext, episode: Episode, warnings: string[] = []): Promise<SeriesFormat | null> {
  if (!episode.formatPath) return null;
  try {
    const open = openDocFor(ctx, episode.formatPath);
    if (open?.state.series) return open.state.series;
    if (open) throw new Error('that document is not a series format');
    const service = studioService(ctx);
    const state = parseProject(await service.readText(episode.formatPath)).state;
    if (!state.series) throw new Error('that file is not a series format');
    return state.series;
  } catch (error) {
    if (episode.formatCache) {
      warnings.push(`The series format "${episode.formatPath}" could not be loaded (${error instanceof Error ? error.message : String(error)}); its cached copy was used.`);
      return readSeriesFormat(episode.formatCache);
    }
    throw new Error(`The series format "${episode.formatPath}" could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Loads every scene the shots use (each once). */
export async function loadScenes(ctx: CommandContext, resolved: Pick<ResolvedEpisode, 'shots'>, cached = false): Promise<Map<string, DocState>> {
  const scenes = new Map<string, DocState>();
  for (const shot of resolved.shots) if (!scenes.has(shot.scene)) scenes.set(shot.scene, await loadScene(ctx, shot.scene, cached));
  return scenes;
}

/** A fixed overview camera for scenes without a camera of their own. */
const OVERVIEW: ShotCamera = { position: [12, 9, 12], target: [0, 1, 0], fov: 40 };

/** What the shot renderer works with during one render. */
export interface ShotEnvironment {
  ctx: CommandContext;
  episode: Episode;
  resolved: ResolvedEpisode;
  scenes: ReadonlyMap<string, DocState>;
  /** Picture runs per scene, kept for the whole render. */
  sequences: Map<string, ShotSequence>;
}

/**
 * Draws the picture of `shot` at episode time t into `target` and returns the camera it was drawn with and
 * the scene as it was drawn. THE single place where a shot becomes pixels: a richer per-set renderer (own
 * sky and light) can replace this function without touching the rest of the episode pipeline.
 */
export async function renderShotPicture(env: ShotEnvironment, shot: ResolvedShot, t: number, target: unknown, width: number, height: number): Promise<{ camera: ShotCamera; scene: DocState }> {
  const viewport = env.ctx.services.viewport;
  if (!viewport?.sequence) throw new Error('The 3D viewport is not ready yet');
  const scene = env.scenes.get(shot.scene)!;
  const animation = scene.animation ?? defaultAnimation();
  const frame = sceneTimeAt(env.resolved, shot, t) * animation.fps;
  // The scene at that frame, with included sets and set shots composed in (core/sets/compose.ts).
  const state = sceneAt(scene, frame);
  const camera: ShotCamera = shotCameraAt(shot, t) ?? (cameraAt(scene.animation, frame) as ShotCamera | null) ?? OVERVIEW;
  let sequence = env.sequences.get(shot.scene);
  if (!sequence) {
    sequence = viewport.sequence({ id: `studio-scene:${shot.scene}`, state: scene });
    env.sequences.set(shot.scene, sequence);
  }
  const cam: ScreenshotCamera = { position: camera.position, target: camera.target, fov: camera.fov };
  await sequence.shot({ width, height, view: 'current', fit: false, camera: cam, shading: shot.shading ?? env.episode.shading }, state, target);
  return { camera, scene: state };
}

/** Renders whole frames of an episode (picture + overlays) into canvases. Call `end` when done. */
export class EpisodeFrames {
  private readonly env: ShotEnvironment;

  constructor(
    ctx: CommandContext,
    readonly episode: Episode,
    readonly resolved: ResolvedEpisode,
    readonly format: SeriesFormat | null,
    scenes: ReadonlyMap<string, DocState>,
  ) {
    this.env = { ctx, episode, resolved, scenes, sequences: new Map() };
  }

  /** Draws the frame at episode time t into `target` (a canvas of width x height). */
  async draw(t: number, target: unknown, width: number, height: number): Promise<{ shot: ResolvedShot | null }> {
    const service = studioService(this.env.ctx);
    const shot = shotAt(this.resolved, t);
    let camera: ShotCamera | null = null;
    let scene: DocState | null = null;
    if (shot) ({ camera, scene } = await renderShotPicture(this.env, shot, t, target, width, height));
    else service.fill(target, this.episode.background);
    service.paint(target, overlayItems(this.episode, this.resolved, this.format, { t, width, height, camera, scene }));
    return { shot };
  }

  end(): void {
    for (const sequence of this.env.sequences.values()) sequence.end();
    this.env.sequences.clear();
  }
}
