// Object parenting: composing and inverting transforms, walking the tree, repairing links of untrusted data. DOM-free.
//
// Model: `SceneObject.transform` is always the object's static WORLD transform, with or without a parent. A child
// only adds `parentId`; its LOCAL transform (in the space of the parent) is derived from the two world transforms.
// Animation keys of a parented object are in the space of its parent. How children follow a parent that a command
// moved is in followParents.ts, how keys change from one space to another in parentKeys.ts.
//
// A transform is position / rotation / scale and cannot hold a shear. With the parent P, the local transform L,
// D = the signs of P.scale and A = |P.scale|:
//   R'      = D * L.R * D
//   W.pos   = P.pos + P.R * (P.scale o L.pos)
//   W.R     = P.R * R'
//   W.scale = L.scale o D o k,   k_i = | A o column_i(R') |
// This equals the matrix product unless a child is turned against a parent whose scale is not uniform (where the
// matrix would shear; the position is exact even then), and it can be inverted for every scale other than 0.
// With `inheritScale: false` only the position follows the parent's scale: W.R = P.R * L.R, W.scale = L.scale.
import { objectIndex } from './objectIndex';
import { own } from './state';
import { apply3, eulerMatrix, multiply3, roundVec3, type Mat3 } from './transformMath';
import type { DocState, SceneObject, Transform, Vec3 } from './types';

type Objects = Readonly<Record<string, SceneObject>>;

/** A parent scale of 0 has no inverse: anything smaller than this counts as this (and 0 as positive). */
export const MIN_PARENT_SCALE = 1e-9;
const usable = (s: number) => (Math.abs(s) >= MIN_PARENT_SCALE ? s : s < 0 ? -MIN_PARENT_SCALE : MIN_PARENT_SCALE);

export const same3 = (a: Vec3, b: Vec3) => a === b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
export const sameTransform = (a: Transform, b: Transform) => a === b || (same3(a.position, b.position) && same3(a.rotation, b.rotation) && same3(a.scale, b.scale));

/** Whether the scale stretches all axes equally (mirrored axes count as well). */
export const isUniformScale = (s: Vec3) => {
  const [x, y, z] = s.map(Math.abs);
  const slack = 1e-9 * Math.max(x, y, z);
  return Math.abs(x - y) <= slack && Math.abs(x - z) <= slack;
};
export const hasZeroScale = (t: Transform) => t.scale.some((s) => Math.abs(s) < MIN_PARENT_SCALE);

/** Whether an object takes over the scale of its parent (`inheritScale` is only ever stored as false). */
export const inheritsScale = (obj: Pick<SceneObject, 'inheritScale'>) => obj.inheritScale !== false;

// ---------------------------------------------------------------------------------------------------------
// Composition

/**
 * Euler XYZ angles in degrees of a rotation matrix, to about 1e-11 degrees. `matrixEuler` rounds to 1e-6, which
 * would add up when a parent moves often. Each angle is taken from what the ones before leave over, so the three
 * together are exact also next to +-90 degrees about Y.
 */
function exactEuler(m: Mat3): Vec3 {
  const x = Math.hypot(m[5], m[8]) < 1e-9 ? 0 : Math.atan2(-m[5], m[8]);
  const c = Math.cos(x);
  const s = Math.sin(x);
  const y = Math.atan2(m[2], c * m[8] - s * m[5]);
  const z = Math.atan2(c * m[3] + s * m[6], c * m[4] + s * m[7]);
  // `+ 0` turns -0 into 0; the rounding gives 90 and not 89.99999999999999.
  const degrees = (a: number) => Math.round((a * 180 * 1e11) / Math.PI) / 1e11 + 0;
  return [degrees(x), degrees(y), degrees(z)];
}

const unrotated = (r: Vec3) => r[0] === 0 && r[1] === 0 && r[2] === 0;
const signs = (s: Vec3, inherit: boolean): Vec3 => (inherit ? [s[0] < 0 ? -1 : 1, s[1] < 0 ? -1 : 1, s[2] < 0 ? -1 : 1] : [1, 1, 1]);
/** D * m * D for a diagonal D of signs. */
const flip = (m: Mat3, d: Vec3): number[] => m.map((v, i) => v * d[Math.floor(i / 3)] * d[i % 3]);
const transpose = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** How much a parent scale stretches each axis of a child turned by `turned` (R' above). */
function stretch(scale: Vec3, turned: () => Mat3): Vec3 {
  const a = scale.map(Math.abs) as Vec3;
  if (a[0] === a[1] && a[0] === a[2]) return a;
  const m = turned();
  return [0, 1, 2].map((i) => Math.hypot(a[0] * m[i], a[1] * m[3 + i], a[2] * m[6 + i])) as Vec3;
}

/** The world transform of a child with the local transform `local` below a parent at `parent`. */
export function composeTransform(parent: Transform, local: Transform, inheritScale = true): Transform {
  const scale = parent.scale.map(usable) as Vec3;
  const still = unrotated(parent.rotation);
  const d = signs(scale, inheritScale);
  const mirrored = d.some((v) => v < 0);
  const offset: Vec3 = [scale[0] * local.position[0], scale[1] * local.position[1], scale[2] * local.position[2]];
  const moved = still ? offset : apply3(eulerMatrix(parent.rotation), offset);
  const turned = () => (mirrored ? flip(eulerMatrix(local.rotation), d) : eulerMatrix(local.rotation));
  const k = inheritScale ? stretch(scale, turned) : null;
  return {
    position: [parent.position[0] + moved[0], parent.position[1] + moved[1], parent.position[2] + moved[2]],
    rotation: still && !mirrored ? local.rotation : exactEuler(still ? turned() : multiply3(eulerMatrix(parent.rotation), turned())),
    scale: k ? [local.scale[0] * d[0] * k[0], local.scale[1] * d[1] * k[1], local.scale[2] * d[2] * k[2]] : local.scale,
  };
}

/** 14 significant digits, and noise around 0 as 0: 0.3 and not 0.30000000000000004, 0 and not 6e-17. */
function tidy(v: number): number {
  const size = Math.abs(v);
  if (size < 1e-14) return 0;
  const unit = 10 ** (13 - Math.floor(Math.log10(size)));
  const rounded = Math.round(v * unit) / unit;
  return Number.isFinite(rounded) ? rounded : v;
}

/** The transform without the noise of the calculation, as it is stored in a document. Arrays it shares with `before` stay as they are. */
export function tidyTransform(t: Transform, before?: Transform): Transform {
  if (t === before) return t;
  return {
    position: t.position === before?.position ? t.position : (t.position.map(tidy) as Vec3),
    rotation: t.rotation,
    scale: t.scale === before?.scale ? t.scale : (t.scale.map(tidy) as Vec3),
  };
}

/** The inverse of `composeTransform`: the local transform that puts a child of `parent` at `world`. */
export function localTransform(parent: Transform, world: Transform, inheritScale = true): Transform {
  const scale = parent.scale.map(usable) as Vec3;
  const still = unrotated(parent.rotation);
  const d = signs(scale, inheritScale);
  const mirrored = d.some((v) => v < 0);
  const back = still ? null : transpose(eulerMatrix(parent.rotation));
  const offset: Vec3 = [world.position[0] - parent.position[0], world.position[1] - parent.position[1], world.position[2] - parent.position[2]];
  const p = back ? apply3(back, offset) : offset;
  // R' = P.R^T * W.R
  const turned = () => (back ? multiply3(back, eulerMatrix(world.rotation)) : eulerMatrix(world.rotation));
  const k = inheritScale ? stretch(scale, turned) : null;
  return tidyTransform({
    position: [p[0] / scale[0], p[1] / scale[1], p[2] / scale[2]],
    rotation: still && !mirrored ? world.rotation : exactEuler(mirrored ? flip(turned(), d) : turned()),
    scale: k ? [(world.scale[0] * d[0]) / k[0], (world.scale[1] * d[1]) / k[1], (world.scale[2] * d[2]) / k[2]] : world.scale,
  });
}

/**
 * The world transform of a child whose static place is `world` (the local transform `rest` below a parent at
 * `from`) when its parent is at `to` and its local transform is `local`. Channels that cannot differ from the
 * static ones are the arrays of `world` themselves, and `world` is returned if none differs: world-space array
 * offsets and the evaluated mesh of a child that only travels then stay valid.
 */
export function moveChild(world: Transform, from: Transform, rest: Transform, to: Transform, local: Transform, inheritScale: boolean): Transform {
  const sameScale = same3(from.scale, to.scale);
  const sameTurn = same3(from.rotation, to.rotation);
  const ownTurn = same3(local.rotation, rest.rotation);
  const keepPosition = same3(local.position, rest.position) && same3(from.position, to.position) && sameTurn && sameScale;
  const keepRotation = ownTurn && sameTurn && (!inheritScale || same3(signs(from.scale, true), signs(to.scale, true)));
  // The stretch by a parent whose scale is not uniform depends on how the child is turned.
  const a = from.scale.map(Math.abs);
  const keepScale = same3(local.scale, rest.scale) && (!inheritScale || (sameScale && (ownTurn || (a[0] === a[1] && a[0] === a[2]))));
  if (keepPosition && keepRotation && keepScale) return world;
  const moved = composeTransform(to, local, inheritScale);
  return {
    position: keepPosition ? world.position : moved.position,
    rotation: keepRotation ? world.rotation : moved.rotation,
    scale: keepScale ? world.scale : moved.scale,
  };
}

// ---------------------------------------------------------------------------------------------------------
// The tree

interface Tree {
  /** Objects with an existing parent, every parent before its children. */
  order: readonly string[];
  children: ReadonlySet<string>;
}

const noChildren: Tree = { order: [], children: new Set() };
const trees = new WeakMap<Objects, Tree>();

/** The parented objects of an (immutable) objects record. Members of a cycle, which only a broken state could have, count as parentless. */
function treeOf(objects: Objects): Tree {
  const known = trees.get(objects);
  if (known) return known;
  let tree = noChildren;
  const { linked } = objectIndex(objects);
  if (linked.length > 0) {
    const order: string[] = [];
    const children = new Set<string>();
    const done = new Set<string>();
    for (const id of linked) {
      // Up to the first object that is settled or has no parent, then down again.
      const chain: string[] = [];
      const seen = new Set<string>();
      let at: string | undefined = id;
      while (at !== undefined && !done.has(at) && !seen.has(at)) {
        seen.add(at);
        chain.push(at);
        const parent: string | undefined = objects[at].parentId;
        at = parent !== undefined && own(objects, parent) ? parent : undefined;
      }
      const cycle = at !== undefined && seen.has(at) ? new Set(chain.slice(chain.indexOf(at))) : null;
      for (const member of chain.reverse()) {
        done.add(member);
        const parent = objects[member].parentId;
        if (cycle?.has(member) || parent === undefined || !own(objects, parent)) continue;
        order.push(member);
        children.add(member);
      }
    }
    tree = { order, children };
  }
  trees.set(objects, tree);
  return tree;
}

/** Ids of all objects that have a parent, every parent before its children. */
export const parentedIds = (objects: Objects): readonly string[] => treeOf(objects).order;

/** The parent of an object, or null at top level (a link to an object that does not exist counts as none). */
export function parentOf(state: Pick<DocState, 'objects'>, id: string): SceneObject | null {
  return treeOf(state.objects).children.has(id) ? state.objects[state.objects[id].parentId!] : null;
}

/** The parents of an object, nearest first. */
export function ancestorsOf(state: Pick<DocState, 'objects'>, id: string): SceneObject[] {
  const result: SceneObject[] = [];
  for (let parent = parentOf(state, id); parent; parent = parentOf(state, parent.id)) result.push(parent);
  return result;
}

/** Ids of the direct children, in outliner order. */
export function childrenOf(state: DocState, id: string): string[] {
  const { children } = treeOf(state.objects);
  return children.size === 0 ? [] : state.order.filter((child) => children.has(child) && state.objects[child].parentId === id);
}

/** Ids of everything below the given objects, parents before children (a given object only if it is below another one). */
export function descendantsOf(state: Pick<DocState, 'objects'>, ids: Iterable<string>): string[] {
  const inside = new Set(ids);
  const result: string[] = [];
  for (const id of parentedIds(state.objects)) {
    if (!inside.has(state.objects[id].parentId!)) continue;
    inside.add(id);
    result.push(id);
  }
  return result;
}

/** Whether `id` would become its own ancestor as a child of `parentId`. */
export const wouldCycle = (state: Pick<DocState, 'objects'>, id: string, parentId: string): boolean =>
  id === parentId || ancestorsOf(state, parentId).some((ancestor) => ancestor.id === id);

/** The ids in layers: first those with no ancestor among them, then those with one, ... (each layer in the given order). */
export function layersOf(state: Pick<DocState, 'objects'>, ids: readonly string[]): string[][] {
  if (parentedIds(state.objects).length === 0) return ids.length > 0 ? [[...ids]] : [];
  const given = new Set(ids);
  const layers: string[][] = [];
  for (const id of ids) {
    const depth = ancestorsOf(state, id).filter((ancestor) => given.has(ancestor.id)).length;
    (layers[depth] ??= []).push(id);
  }
  return layers.filter((layer) => layer !== undefined);
}

// Objects are immutable, so the local transform belongs to the object and the transform its parent had.
const locals = new WeakMap<SceneObject, { parent: Transform; local: Transform }>();

/** The static local transform of an object: in the space of its parent, or its world transform without one. */
export function localOf(state: Pick<DocState, 'objects'>, obj: SceneObject): Transform {
  const parent = parentOf(state, obj.id);
  if (!parent) return obj.transform;
  const hit = locals.get(obj);
  if (hit && hit.parent === parent.transform) return hit.local;
  const local = localTransform(parent.transform, obj.transform, inheritsScale(obj));
  locals.set(obj, { parent: parent.transform, local });
  return local;
}

/** What results report about a parented object besides its world transform; nothing for any other object. */
export function parentInfo(state: Pick<DocState, 'objects'>, obj: SceneObject): { parentId?: string; localTransform?: Transform; inheritScale?: false } {
  const parent = parentOf(state, obj.id);
  if (!parent) return {};
  const local = localOf(state, obj);
  return {
    parentId: parent.id,
    localTransform: { position: roundVec3(local.position), rotation: roundVec3(local.rotation), scale: roundVec3(local.scale) },
    ...(inheritsScale(obj) ? {} : { inheritScale: false as const }),
  };
}

/**
 * Where the descendants of moved objects are, for the preview of a drag: `moved` holds new world transforms, the
 * result those of everything below that is not in `moved` itself.
 */
export function movedDescendants(state: Pick<DocState, 'objects'>, moved: ReadonlyMap<string, Transform>): Map<string, Transform> {
  const result = followingPlaces(state, moved);
  for (const id of moved.keys()) result.delete(id);
  return result;
}

/** The same with those in `moved` that are below others: where they would be if they only followed. */
export function followingPlaces(state: Pick<DocState, 'objects'>, moved: ReadonlyMap<string, Transform>): Map<string, Transform> {
  const result = new Map<string, Transform>();
  for (const id of parentedIds(state.objects)) {
    const obj = state.objects[id];
    const parent = state.objects[obj.parentId!];
    const to = moved.get(parent.id) ?? result.get(parent.id);
    if (!to) continue;
    const local = localOf(state, obj);
    result.set(id, moveChild(obj.transform, parent.transform, local, to, local, inheritsScale(obj)));
  }
  return result;
}

/** The object without its parent link. */
export function withoutParent(obj: SceneObject): SceneObject {
  const { parentId: _parentId, inheritScale: _inheritScale, parentBone: _parentBone, ...rest } = obj;
  return rest;
}

/**
 * Makes the parent links of untrusted data valid: a link to an object that does not exist and one link of every
 * cycle (that of its first object) are dropped. The objects stay where they are. Returns the same record if all is well.
 */
export function repairParents(objects: Objects): Objects {
  let fixed: Record<string, SceneObject> | null = null;
  for (const id of Object.keys(objects)) {
    const at = (key: string) => own(fixed ?? objects, key);
    const obj = objects[id];
    if (obj.parentId === undefined) {
      if (obj.inheritScale !== undefined || obj.parentBone !== undefined) (fixed ??= { ...objects })[id] = withoutParent(obj);
      continue;
    }
    const seen = new Set([id]);
    let parent = at(obj.parentId);
    const dangling = parent === undefined;
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      parent = parent.parentId === undefined ? undefined : at(parent.parentId);
    }
    // Only cut when the chain comes back to this object; a cycle further up is cut at its own members.
    if (dangling || parent?.id === id) (fixed ??= { ...objects })[id] = withoutParent(obj);
  }
  return fixed ?? objects;
}
