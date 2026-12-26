import { instanceWorldTransform } from '../instances/model';
import { mirrorBoneMap } from '../rig/mirrorNames';
import { own } from '../state';
import type { Bone, DocState, Modifier, PolyMesh, SceneObject, Transform } from '../types';
import { array } from './array';
import { boolean, initManifold, manifoldReady, relativeMatrix } from './boolean';
import { mirror } from './mirror';
import { subdivide } from './subdivide';

export interface Evaluated {
  /** The object's mesh after all enabled modifiers, in the object's local space. */
  mesh: PolyMesh;
  /** Error message per modifier id for modifiers that failed and were skipped. */
  errors: Readonly<Record<string, string>>;
}

/** What a boolean modifier operates with, or the reason why it cannot. */
type Target = { object: SceneObject; evaluated: Evaluated } | string;

/** True if `fromId` depends on `toId` through enabled boolean modifiers. */
function dependsOn(state: DocState, fromId: string, toId: string, seen = new Set<string>()): boolean {
  if (fromId === toId) return true;
  if (seen.has(fromId)) return false;
  seen.add(fromId);
  return (own(state.objects, fromId)?.modifiers ?? []).some(
    (m) => m.type === 'boolean' && m.enabled && m.targetId !== null && dependsOn(state, m.targetId, toId, seen),
  );
}

function resolveTarget(state: DocState, object: SceneObject, targetId: string | null): Target {
  if (targetId === null) return 'No target object is set';
  if (targetId === object.id) return 'An object cannot be its own boolean target';
  const target = own(state.objects, targetId);
  if (!target) return `The target object "${targetId}" does not exist`;
  if (dependsOn(state, targetId, object.id)) return 'The boolean targets form a cycle (the target depends on this object)';
  if (target.instances && !target.instances.items.some((i) => i.visible !== false)) return 'The target instance set has no visible instances';
  return { object: target, evaluated: evaluateObject(state, targetId) };
}

/** Where the target's mesh stands: at the object, or for an instance set at each of its visible instances. */
function placements(target: SceneObject): Transform[] {
  if (!target.instances) return [target.transform];
  return target.instances.items.filter((i) => i.visible !== false).map((i) => instanceWorldTransform(target, i));
}

function sameOrientation(a: Transform, b: Transform): boolean {
  return a === b || [0, 1, 2].every((i) => a.rotation[i] === b.rotation[i] && a.scale[i] === b.scale[i]);
}

function sameTarget(a: Target, b: Target): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  // The item list, not the set: selecting instances or editing their tracks keeps it.
  return a.object.transform === b.object.transform && a.object.instances?.items === b.object.instances?.items && a.evaluated === b.evaluated;
}

/**
 * The bones of the armature that bends a skinned object, when its mirror modifier needs their names (the mirrored half
 * moves with the bones of the other side): their list, which changes when a bone is renamed, added or removed. Else undefined.
 */
function mirrorBones(state: DocState, object: SceneObject): readonly Bone[] | undefined {
  if (!object.skin || !object.mesh.weights || !object.modifiers.some((m) => m.enabled && m.type === 'mirror' && m.axes.x)) return undefined;
  return own(state.objects, object.skin.armatureId)?.armature?.bones;
}

function applyResolved(state: DocState, object: SceneObject, mesh: PolyMesh, modifier: Modifier, target: Target | null): PolyMesh {
  switch (modifier.type) {
    case 'mirror': {
      const bones = mirrorBones(state, object);
      const other = bones && mirrorBoneMap({ bones });
      return mirror(mesh, modifier.axes, modifier.mergeDistance, other && other.size > 0 ? (id) => other.get(id) ?? id : undefined);
    }
    case 'subdivision':
      return subdivide(mesh, modifier.levels);
    case 'array':
      return array(mesh, modifier.count, modifier.offset, { ...modifier, transform: object.transform });
    case 'boolean': {
      if (typeof target === 'string') throw new Error(target);
      const matrices = placements(target!.object).map((placement) => {
        const matrix = relativeMatrix(placement, object.transform);
        if (!matrix) throw new Error('The object has a scale of zero');
        return matrix;
      });
      return boolean(mesh, target!.evaluated.mesh, matrices, modifier.operation);
    }
  }
}

/** Applies one modifier of `object` to `mesh` (in the object's local space). Throws if it cannot be applied. */
export function applyModifier(state: DocState, object: SceneObject, mesh: PolyMesh, modifier: Modifier): PolyMesh {
  const target = modifier.type === 'boolean' ? resolveTarget(state, object, modifier.targetId) : null;
  return applyResolved(state, object, mesh, modifier, target);
}

interface CacheEntry {
  objectId: string;
  mesh: PolyMesh;
  transform: Transform;
  /** Whether the WASM was loaded when this was computed. */
  ready: boolean;
  /** One per enabled boolean modifier, in stack order. Empty: the result depends on mesh + modifiers only. */
  targets: Target[];
  /**
   * An enabled array modifier offsets in world space, so the result depends on the object's rotation and scale.
   * (Commands that change those rewrite the offset - worldOffsets.ts -, which gives a new modifier list anyway;
   * animated poses come with the offsets in local form, so playback does not get here.)
   */
  worldArray: boolean;
  /** The bones list of the armature, when a mirror modifier of a skinned object reads their names (see `mirrorBones`). */
  bones: readonly Bone[] | undefined;
  result: Evaluated;
}

// Unchanged objects keep their identity across state changes, so identity is the cache key. The
// second map keeps results alive across changes that do not matter here (rename, visibility, and
// the transform unless a boolean is involved).
const byObject = new WeakMap<SceneObject, CacheEntry>();
const byModifiers = new WeakMap<readonly Modifier[], CacheEntry>();
const unmodified = new WeakMap<PolyMesh, Evaluated>();

function isValid(entry: CacheEntry | undefined, state: DocState, object: SceneObject): entry is CacheEntry {
  if (!entry || entry.mesh !== object.mesh) return false;
  if (entry.worldArray && !sameOrientation(entry.transform, object.transform)) return false;
  if (entry.bones !== mirrorBones(state, object)) return false;
  if (entry.targets.length === 0) return true;
  if (entry.objectId !== object.id || entry.transform !== object.transform || entry.ready !== manifoldReady()) return false;
  let i = 0;
  for (const m of object.modifiers) {
    if (m.type === 'boolean' && m.enabled && !sameTarget(entry.targets[i++], resolveTarget(state, object, m.targetId))) return false;
  }
  return true;
}

/**
 * Evaluates an object's modifier stack. Cached: repeated calls with unchanged inputs return the
 * same `Evaluated` object, and an object without enabled modifiers returns its base mesh itself.
 * Modifiers that fail (see `errors`) are skipped. Boolean modifiers need `initModifiers()` to have
 * resolved; until then they are skipped with an error, and the next call after it returns a new result.
 */
export function evaluateObject(state: DocState, objectId: string): Evaluated {
  const object = own(state.objects, objectId);
  if (!object) throw new Error(`Object "${objectId}" does not exist`);
  const enabled = object.modifiers.filter((m) => m.enabled);
  if (enabled.length === 0) {
    let plain = unmodified.get(object.mesh);
    if (!plain) unmodified.set(object.mesh, (plain = { mesh: object.mesh, errors: {} }));
    return plain;
  }

  let entry = byObject.get(object);
  if (!isValid(entry, state, object)) {
    entry = byModifiers.get(object.modifiers);
    if (!isValid(entry, state, object)) {
      const ready = manifoldReady();
      const targets: Target[] = [];
      const errors: Record<string, string> = {};
      let mesh = object.mesh;
      for (const modifier of enabled) {
        let target: Target | null = null;
        if (modifier.type === 'boolean') targets.push((target = resolveTarget(state, object, modifier.targetId)));
        try {
          mesh = applyResolved(state, object, mesh, modifier, target);
        } catch (error) {
          errors[modifier.id] = error instanceof Error ? error.message : String(error);
        }
      }
      const worldArray = enabled.some((m) => m.type === 'array' && m.offsetSpace === 'world');
      entry = { objectId, mesh: object.mesh, transform: object.transform, ready, targets, worldArray, bones: mirrorBones(state, object), result: { mesh, errors } };
      byModifiers.set(object.modifiers, entry);
    }
    byObject.set(object, entry);
  }
  return entry.result;
}

/** The mesh `evaluateObject` last computed for exactly this object and still holds for it, if any. */
export function cachedEvaluation(object: SceneObject): PolyMesh | undefined {
  return byObject.get(object)?.result.mesh;
}

/**
 * The evaluated mesh held for `object` that `newer`, its next version, does not share. `newer` need not have
 * been evaluated yet: then this says whether evaluating it would take over the result (a change of a boolean's
 * target is left aside, as it does not give the object a new version).
 */
export function unsharedEvaluation(object: SceneObject, newer: SceneObject | undefined): PolyMesh | undefined {
  const entry = byObject.get(object);
  if (!entry) return undefined;
  const { mesh } = entry.result;
  if (!newer) return mesh;
  const next = byObject.get(newer);
  if (next) return next.result.mesh === mesh ? undefined : mesh;
  const takenOver =
    newer.mesh === entry.mesh &&
    newer.modifiers === object.modifiers &&
    !(entry.worldArray && !sameOrientation(entry.transform, newer.transform)) &&
    (entry.targets.length === 0 || (newer.id === entry.objectId && newer.transform === entry.transform));
  return takenOver ? undefined : mesh;
}

/** Loads what boolean modifiers need (WASM). Resolves immediately once loaded. */
export function initModifiers(): Promise<void> {
  return initManifold();
}
