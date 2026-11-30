// What a document shows at a frame once its references are resolved: set inclusions replaced by the set's
// content (with the inclusion's parameters, transform and the set's own animation), particle objects by
// their particles, and - inside a set shot - the whole picture by the shot's set with its own sky and light.
//
// RENDER SERVICE FOR OTHER DOCUMENT TYPES (episodes, storyboards): `sceneAt(state, frame)` is the one function
// to call before handing a document's state to the viewport (`ViewportService.screenshot` / `sequence`) or to
// the path tracer (`RenderService`): it returns a plain DocState of the picture at that frame, with the
// `render` settings (environment, sun, ground) of whatever set is on screen. `setFrameState(path, frame,
// params)` gives one set on its own (e.g. a shot of an episode that points at a set), and `renderSetFrame`
// (core/sets/render.ts, MCP `set_render_frame`) renders it through a camera.
import { animatedState, DEFAULT_FPS } from '../animation';
import { particleMesh } from '../particles/particles';
import { eulerMatrix, rotateAbout, scaleAbout } from '../transformMath';
import type { DocState, Material, Modifier, SceneObject, Texture, Transform } from '../types';
import { setKey, setLibrary, type SetLibrary } from './library';
import { applySetParams, resolveParams, type ParamValues } from './params';
import type { SetShot } from './types';

/** Separates the inclusion's id from the id of the object inside the set in composed object ids. */
export const SET_CHILD_SEPARATOR = '::';
/** Sets inside sets are resolved this deep. */
const MAX_DEPTH = 4;

export interface ComposeOptions {
  /** Apply the document's own animation (false: the static pose, as in edit mode). Default true. */
  animate?: boolean;
  /** Replace the picture by a set shot that covers the frame. Default true. */
  shots?: boolean;
  library?: SetLibrary;
}

/** The world transform of `child` (relative to a parent) under `parent`. */
export function composeTransform(parent: Transform, child: Transform): Transform {
  const scaled = scaleAbout(child, [0, 0, 0], parent.scale);
  const rotated = rotateAbout(scaled, [0, 0, 0], eulerMatrix(parent.rotation));
  const [x, y, z] = rotated.position;
  return { ...rotated, position: [x + parent.position[0], y + parent.position[1], z + parent.position[2]] };
}

/** The set shot that covers a frame, if any (the later one wins where shots overlap). */
export function shotAt(state: DocState, frame: number): SetShot | undefined {
  const shots = state.setShots;
  if (!shots || shots.length === 0) return undefined;
  const f = Math.floor(frame);
  let found: SetShot | undefined;
  for (const shot of shots) if (shot.from <= f && f <= shot.to) found = shot;
  return found;
}

/** Whether a state needs composing at all (cheap check, used to skip the work for plain documents). */
export function hasReferences(state: DocState): boolean {
  if (state.setShots && state.setShots.length > 0) return true;
  for (const id of state.order) {
    const obj = state.objects[id];
    if (obj && (obj.setRef || obj.particles)) return true;
  }
  return false;
}

/** States this module produced: composing them again changes nothing. */
const composed = new WeakSet<DocState>();
/** Last result per input state (playback asks for frame after frame of the same state). */
const lastResult = new WeakMap<DocState, { frame: number; version: number; shots: boolean; animate: boolean; result: DocState }>();
/** Composed child objects per (inner object, inclusion transform), so unchanged children keep their identity. */
const childCache = new WeakMap<SceneObject, { ref: SceneObject; id: string; materialId: string | null; result: SceneObject }>();
/** Merged materials and textures per (parent materials, inner materials). */
const materialCache = new WeakMap<object, WeakMap<object, { input: object; materials: Record<string, Material>; textures: Record<string, Texture> }>>();

/**
 * The picture of a document at `frame`: see the module comment. Returns `state` itself for documents
 * without references (and, with `animate`, the result of `animatedState`). Sets that are not loaded yet
 * are asked for and left out until they are (the library notifies its subscribers when they arrive).
 */
export function sceneAt(state: DocState, frame: number, options: ComposeOptions = {}): DocState {
  const animate = options.animate ?? true;
  const shots = options.shots ?? true;
  const library = options.library ?? setLibrary;
  if (composed.has(state)) return state;
  const base = animate ? animatedState(state, frame) : state;
  if (!hasReferences(state)) return base;
  const cached = lastResult.get(state);
  if (cached && cached.frame === frame && cached.version === library.version && cached.shots === shots && cached.animate === animate) return cached.result;
  let result: DocState;
  const shot = shots ? shotAt(state, frame) : undefined;
  if (shot) {
    const inner = setFrameState(shot.path, frame - shot.from + (shot.setFrame ?? 0), shot.params, library);
    result = inner
      ? {
          ...inner,
          selection: [],
          activeId: null,
          edit: null,
          // The document's camera keys drive the shot (read in the set's coordinates); the set's own tracks are applied already.
          ...(state.animation ? { animation: { ...state.animation, tracks: {} } } : {}),
          setShots: undefined,
        }
      : expand(base, frame, library, [], state);
  } else {
    result = expand(base, frame, library, [], state);
  }
  composed.add(result);
  lastResult.set(state, { frame, version: library.version, shots, animate, result });
  return result;
}

/**
 * One set on its own at a frame of its own timeline, with parameter values: its objects animated, its
 * parameter rules applied, its inclusions and particles resolved. Null if the set is not loaded (it is then
 * asked for). The result carries the set's own render settings (sky, sun, ground).
 */
export function setFrameState(path: string, frame: number, params: ParamValues | undefined, library: SetLibrary = setLibrary): DocState | null {
  const loaded = library.get(path);
  if (!loaded) {
    void library.load(path).catch(() => undefined);
    return null;
  }
  return setContent(loaded.state, frame, params, library, [setKey(path)]);
}

function setContent(set: DocState, frame: number, params: ParamValues | undefined, library: SetLibrary, stack: readonly string[]): DocState {
  const values = resolveParams(set.set?.params ?? [], params);
  const animated = applySetParams(animatedState(set, Math.max(0, frame)), values);
  return expand(animated, frame, library, stack, set);
}

/** `base` with inclusions expanded and particles turned into meshes. `source` is the un-animated state. */
function expand(base: DocState, frame: number, library: SetLibrary, stack: readonly string[], source: DocState): DocState {
  let objects: Record<string, SceneObject> | null = null;
  let order: string[] | null = null;
  let materials: Record<string, Material> = base.materials as Record<string, Material>;
  let textures: Record<string, Texture> = base.textures as Record<string, Texture>;
  const fps = source.animation?.fps ?? DEFAULT_FPS;
  for (let n = 0; n < base.order.length; n++) {
    const id = base.order[n];
    const obj = base.objects[id];
    if (order) order.push(id);
    if (!obj) continue;
    if (obj.particles) {
      objects ??= { ...base.objects };
      const { particles, ...rest } = obj;
      objects[id] = { ...rest, mesh: particleMesh(particles, frame, fps) };
      continue;
    }
    if (!obj.setRef) continue;
    const key = setKey(obj.setRef.path);
    if (stack.includes(key) || stack.length >= MAX_DEPTH) continue;
    const loaded = library.get(obj.setRef.path);
    if (!loaded) {
      void library.load(obj.setRef.path).catch(() => undefined);
      continue;
    }
    const inner = setContent(loaded.state, frame - (obj.setRef.frameOffset ?? 0), obj.setRef.params, library, [...stack, key]);
    objects ??= { ...base.objects };
    if (!order) order = base.order.slice(0, n + 1);
    const merged = mergeLooks(materials, textures, inner, id);
    materials = merged.materials;
    textures = merged.textures;
    for (const innerId of inner.order) {
      const child = inner.objects[innerId];
      if (!child) continue;
      const composedChild = placeChild(obj, child, id);
      objects[composedChild.id] = composedChild;
      order.push(composedChild.id);
    }
  }
  if (!objects) return base;
  return { ...base, objects, order: order ?? base.order, materials, textures };
}

/** A child of an inclusion as an object of the document: prefixed ids, world transform, the inclusion's group. */
function placeChild(ref: SceneObject, child: SceneObject, refId: string): SceneObject {
  const id = `${refId}${SET_CHILD_SEPARATOR}${child.id}`;
  const materialId = child.materialId === null ? null : child.materialId.startsWith('param-color-') ? child.materialId : `${refId}${SET_CHILD_SEPARATOR}${child.materialId}`;
  const cached = childCache.get(child);
  if (cached && cached.ref.transform === ref.transform && cached.ref.visible === ref.visible && cached.id === id && cached.materialId === materialId && cached.ref.groupId === ref.groupId) return cached.result;
  const modifiers: readonly Modifier[] = child.modifiers.some((m) => m.type === 'boolean' && m.targetId)
    ? child.modifiers.map((m) => (m.type === 'boolean' && m.targetId ? { ...m, targetId: `${refId}${SET_CHILD_SEPARATOR}${m.targetId}` } : m))
    : child.modifiers;
  const { setRef: _setRef, particles: _particles, ...plain } = child;
  const result: SceneObject = {
    ...plain,
    id,
    transform: composeTransform(ref.transform, child.transform),
    visible: ref.visible && child.visible,
    groupId: ref.groupId,
    materialId,
    modifiers,
  };
  childCache.set(child, { ref, id, materialId, result });
  return result;
}

/** The document's materials and textures plus the set's, under prefixed ids. */
function mergeLooks(materials: Record<string, Material>, textures: Record<string, Texture>, inner: DocState, refId: string): { materials: Record<string, Material>; textures: Record<string, Texture> } {
  if (Object.keys(inner.materials).length === 0) return { materials, textures };
  let byInner = materialCache.get(materials);
  if (!byInner) materialCache.set(materials, (byInner = new WeakMap()));
  const cached = byInner.get(inner.materials);
  if (cached && cached.input === textures) return { materials: cached.materials, textures: cached.textures };
  const prefix = (id: string) => (id.startsWith('param-color-') ? id : `${refId}${SET_CHILD_SEPARATOR}${id}`);
  const nextMaterials = { ...materials };
  const nextTextures = { ...textures };
  for (const material of Object.values(inner.materials)) {
    const maps = Object.fromEntries(Object.entries(material.maps).map(([slot, tex]) => [slot, tex ? prefix(tex) : tex]));
    nextMaterials[prefix(material.id)] = { ...material, id: prefix(material.id), maps };
  }
  for (const texture of Object.values(inner.textures)) nextTextures[prefix(texture.id)] = { ...texture, id: prefix(texture.id) };
  byInner.set(inner.materials, { input: textures, materials: nextMaterials, textures: nextTextures });
  return { materials: nextMaterials, textures: nextTextures };
}

/**
 * The document object an id of a composed scene belongs to: the inclusion for an object inside a set,
 * the id itself for the document's own objects, null for anything else (a set shown by a set shot).
 */
export function ownerId(state: DocState, composedId: string): string | null {
  if (Object.hasOwn(state.objects, composedId)) return composedId;
  const at = composedId.indexOf(SET_CHILD_SEPARATOR);
  if (at < 0) return null;
  const owner = composedId.slice(0, at);
  return Object.hasOwn(state.objects, owner) ? owner : null;
}

/** The inclusions of a document, in outliner order. */
export function setInclusions(state: DocState): SceneObject[] {
  return state.order.map((id) => state.objects[id]).filter((obj): obj is SceneObject => obj?.setRef !== undefined);
}
