// Cross-fading two clips for the blend preview (`clip.preview_blend`): mixes two EVALUATED states of the same document.
// Position and scale are mixed linearly, rotations by slerp along the short way, per object. Nothing here is stored or
// exported (engines blend clips themselves). `blendTransform` is the one hook: bones add their own `blendPose` next to it
// and call it from `blendStates`. DOM-free, pure.
import { eulerQuaternion, quaternionEuler, turned } from './animation';
import { composeTransform, hasZeroScale, inheritsScale, localTransform, parentedIds } from './hierarchy';
import type { Armature, BonePose, DocState, SceneObject, Transform, Vec3 } from './types';

const mix3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Euler XYZ degrees (as everywhere in the document) mixed along the shortest rotation. */
export function slerpEuler(a: Vec3, b: Vec3, t: number): Vec3 {
  if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) return a;
  const q = new Float64Array(8);
  eulerQuaternion(a, q, 0);
  eulerQuaternion(b, q, 4);
  let dot = q[0] * q[4] + q[1] * q[5] + q[2] * q[6] + q[3] * q[7];
  // q and -q are the same rotation: take the near side.
  const sign = dot < 0 ? -1 : 1;
  dot *= sign;
  let wa = 1 - t;
  let wb = t;
  if (dot < 0.999999) {
    const angle = Math.acos(dot);
    const sin = Math.sin(angle);
    wa = Math.sin((1 - t) * angle) / sin;
    wb = Math.sin(t * angle) / sin;
  }
  wb *= sign;
  const x = wa * q[0] + wb * q[4];
  const y = wa * q[1] + wb * q[5];
  const z = wa * q[2] + wb * q[6];
  const w = wa * q[3] + wb * q[7];
  const n = Math.sqrt(x * x + y * y + z * z + w * w);
  return quaternionEuler(x / n, y / n, z / n, w / n);
}

/** The weight of `to` after `elapsed` seconds of a cross-fade of `duration` seconds: 0 at the start, 1 from the end on (at once for a duration of 0). */
export function blendWeight(elapsed: number, duration: number): number {
  if (duration <= 0) return 1;
  return Math.min(1, Math.max(0, elapsed / duration));
}

/**
 * The frame a clip of `frameCount` frames at `fps` shows `elapsed` seconds after its start (fractional, so that the blend
 * is smooth): it wraps round when it `loops`, else it holds its last frame, as an engine does with a clip that does not loop.
 */
export function loopFrame(elapsed: number, fps: number, frameCount: number, loops = true): number {
  const count = Math.max(1, Math.floor(frameCount));
  const frame = Math.max(0, elapsed) * fps;
  if (count === 1) return 0;
  if (!loops) return Math.min(frame, count - 1);
  return frame % count > count - 1 ? count - 1 : frame % count;
}

/** `a` at weight 0 and `b` at weight 1 (clamped); the same object for a weight of 0 (or of 1 when they are equal). */
export function blendTransform(a: Transform, b: Transform, weight: number): Transform {
  const t = Math.min(1, Math.max(0, Number.isNaN(weight) ? 0 : weight));
  if (t === 0 || a === b) return a;
  return { position: mix3(a.position, b.position, t), rotation: slerpEuler(a.rotation, b.rotation, t), scale: mix3(a.scale, b.scale, t) };
}

/**
 * The pose of the armature `a` (weight 0) fading into that of `b` (weight 1), per bone: position and scale linear, rotation by
 * slerp, a bone without pose being at rest. Bones are those of `a`. The same armature for a weight of 0 or when both poses are
 * the same.
 */
export function blendPose(a: Armature, b: Armature, weight: number): Armature {
  const t = Math.min(1, Math.max(0, Number.isNaN(weight) ? 0 : weight));
  if (t === 0 || a === b || a.pose === b.pose) return a;
  const pose: Record<string, BonePose> = {};
  for (const bone of a.bones) {
    const [p, q] = [a.pose?.[bone.id], b.pose?.[bone.id]];
    if (p === q) {
      if (p) pose[bone.id] = p;
      continue;
    }
    const blended: BonePose = {
      position: mix3(p?.position ?? REST_POSITION, q?.position ?? REST_POSITION, t),
      rotation: slerpEuler(p?.rotation ?? REST_POSITION, q?.rotation ?? REST_POSITION, t),
      scale: mix3(p?.scale ?? REST_SCALE, q?.scale ?? REST_SCALE, t),
    };
    pose[bone.id] = blended;
  }
  return { ...a, pose };
}

const REST_POSITION: Vec3 = [0, 0, 0];
const REST_SCALE: Vec3 = [1, 1, 1];

/**
 * The state `from` (weight 0) fading into `to` (weight 1): every object they share gets the mix of its two transforms;
 * armatures get the mix of their two poses (`blendPose`);
 * visibility switches at half. `from` and `to` are the same document evaluated at two frames or in two clips.
 * Objects that are in only one of them stay as they are in `from`. Returns `from` itself for a weight of 0.
 */
export function blendStates(from: DocState, to: DocState, weight: number, statics: DocState['objects'] = from.objects): DocState {
  const t = Math.min(1, Math.max(0, Number.isNaN(weight) ? 0 : weight));
  if (t === 0) return from;
  // Fully faded: `to` itself, whose objects keep their identity (and are already turned against the statics).
  if (t === 1) return to;
  let objects: Record<string, SceneObject> | null = null;
  const put = (id: string, a: SceneObject, transform: Transform, visible: boolean) => {
    objects ??= { ...from.objects };
    // `statics` holds the resting object, so that modifiers with world offsets follow the new transform (as in animatedState).
    const made = turned(Object.hasOwn(statics, id) ? statics[id] : a, transform, visible);
    // Instance sets keep the instances evaluated for the frame.
    const kept = a.instances ? { ...made, instances: a.instances } : made;
    // An armature keeps the pose evaluated for the frame (the statics have the static one).
    objects[id] = a.armature ? { ...kept, armature: a.armature } : kept;
  };
  const parented = new Set(parentedIds(from.objects));
  for (const [id, a] of Object.entries(from.objects)) {
    if (parented.has(id)) continue;
    const b = Object.hasOwn(to.objects, id) ? to.objects[id] : undefined;
    if (!b || b === a) continue;
    const transform = blendTransform(a.transform, b.transform, t);
    const visible = t < 0.5 ? a.visible : b.visible;
    if (transform !== a.transform || visible !== a.visible) put(id, a, transform, visible);
  }
  // Children (the scene is flat: their transforms are WORLD transforms) are mixed in the space of their parent and then
  // placed on the blended parent, parents first, so that they stay attached as in an engine.
  for (const id of parentedIds(from.objects)) {
    const a = from.objects[id];
    const b = Object.hasOwn(to.objects, id) ? to.objects[id] : undefined;
    const parentId = a.parentId;
    if (!b || parentId === undefined || !Object.hasOwn(from.objects, parentId) || !Object.hasOwn(to.objects, parentId)) continue;
    const parentA = from.objects[parentId].transform;
    const parentB = to.objects[parentId].transform;
    const parentNow = (objects ?? from.objects)[parentId].transform;
    const visible = t < 0.5 ? a.visible : b.visible;
    if (b === a && parentNow === parentA && visible === a.visible) continue;
    if (hasZeroScale(parentA) || hasZeroScale(parentB) || hasZeroScale(parentNow)) continue;
    const inherit = inheritsScale(a);
    const local = blendTransform(localTransform(parentA, a.transform, inherit), localTransform(parentB, b.transform, inherit), t);
    put(id, a, composeTransform(parentNow, local, inherit), visible);
  }
  // Armatures: the mix of the two poses (the objects above are blended by transform alone).
  for (const [id, a] of Object.entries(from.objects)) {
    if (!a.armature) continue;
    const b = Object.hasOwn(to.objects, id) ? to.objects[id] : undefined;
    if (!b?.armature) continue;
    const current = (objects ?? from.objects)[id];
    const armature = blendPose(a.armature, b.armature, t);
    if (armature === current.armature) continue;
    objects ??= { ...from.objects };
    objects[id] = { ...current, armature };
  }
  return objects ? { ...from, objects } : from;
}
