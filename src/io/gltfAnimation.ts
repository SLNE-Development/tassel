// The keyframe animation of a document as a glTF animation: ONE `Animation` becomes ONE glTF animation (samplers,
// channels and the data of their accessors). The loop over several animations (clips) and bone channels are left to
// whoever adds them; this file only knows the nodes of one `NodePlan` and the tracks of one `Animation`.
//
// Which channel is written how (position / scale; rotations are quaternions on the path of core/animation.ts):
//   only linear keys                                 LINEAR, the keys
//   only step keys                                   STEP, the keys
//   smooth, or smooth and linear (not rotations)     CUBICSPLINE, exact (3t^2 - 2t^3 is a cubic, a line is one too)
//   everything else: smooth rotations, step mixed    sampled at every whole frame, keys that a line through their
//   with other keys, a value before the first key,   neighbours reproduces are removed, LINEAR; a jump gets a second
//   children of a parent whose scale is not          key 0.01 frame before it
//   uniform, scale and visibility together
//   visibility                                       scale 0 / the real scale, STEP, on the node of the mesh
//
// A key is written directly only where a node's local transform equals the key values: an object without a parent, or one
// that takes over the scale of a parent that is not split (gltfNodes.ts), so that nodes multiply what the document composes.
// Everything else is sampled from `animatedState`, which is also what the viewport shows.
//
// Times are frame / fps. glTF has no duration, loaders take the time of the last key: keys after `frameCount` are cut,
// every channel ends with a key at `frameCount` that holds the value there (a key the user puts there closes a loop).
import { bonePoseAt, boneTracksOf, evaluateTrack, holdsBefore, worldTransformAt } from '../core/animation';
import { shownLaterIds } from '../core/animationShown';
import { combine } from '../core/assets/model';
import { ancestorsOf, hasZeroScale, inheritsScale, isUniformScale, localOf, localTransform, parentOf } from '../core/hierarchy';
import type { RootBone } from '../core/rig/model';
import { own } from '../core/state';
import type { Animation, DocState, ExportFormat, InstanceItem, ObjectTrack, SceneObject, Transform, Vec3 } from '../core/types';
import type { NodeOptions, NodePlan, TesselNode } from './gltfNodes';
import { boneLocals } from './gltfSkin';
import { removeHorizontalMotion, type RemovedMotion } from './gltfRootMotion';

type Json = Record<string, unknown>;
type Quat = [number, number, number, number];
type Channel = 'position' | 'rotation' | 'scale';
type Interpolation = 'LINEAR' | 'STEP' | 'CUBICSPLINE';

/** How many numbers sampled channels may hold in one file. */
export const MAX_SAMPLED_VALUES = 2_000_000;
/** A jump gets a key this many frames before it. */
const JUMP = 0.01;
/** Two rotations whose quaternions have a dot product below this are about 180 degrees apart (170). */
const OPPOSITE = Math.cos((85 * Math.PI) / 180);
const UNIT: Vec3 = [1, 1, 1];
const CHANNELS: readonly Channel[] = ['position', 'rotation', 'scale'];

/** Adds an array to the binary buffer as an accessor and returns its index. Animation data has no buffer view target. */
export type AccessorSink = (data: Float32Array, type: 'SCALAR' | 'VEC3' | 'VEC4', bounds: boolean) => number;

// ---------------------------------------------------------------------------------------------------------
// Before the nodes

export interface Motion {
  /** What `planNodes` needs: nodes for the animated objects, separate scale nodes, hidden objects that are shown later. */
  nodes: Required<Pick<NodeOptions, 'own' | 'split' | 'hidden'>>;
  /** What is known before anything is written. */
  warnings: string[];
}

const hasFaces = (obj: SceneObject) => obj.asset !== undefined || obj.instances !== undefined || obj.mesh.faces.length > 0;

/** Assets with several parts and instance sets are written as pieces (core/assets/model.ts `flattenAssets`). */
function hasPieces(source: DocState, obj: SceneObject): boolean {
  return obj.instances !== undefined || (obj.asset !== undefined && (own(source.assets ?? {}, obj.asset.id)?.parts.length ?? 0) > 1);
}

/**
 * Which objects need nodes of their own, which need their scale apart from their hierarchy node (anything that has
 * something below it and a scale that is not uniform at some frame, or that is hidden at some frame), and which are
 * hidden in the document but written because a key shows them. For ONE `animation` (a clip); the results of several are merged by the caller.
 */
export function planMotion(source: DocState, animation: Animation, ids?: readonly string[]): Motion {
  const { tracks, frameCount } = animation;
  const only = ids ? new Set(ids) : null;
  const shown = new Set(shownLaterIds(source, ids, animation));
  const warnings: string[] = [];
  if (animation.camera.length > 0) warnings.push(`The ${animation.camera.length} camera key(s) are not exported: glTF has no animation of the editor camera.`);

  const exported = new Set<string>();
  for (const id of source.order) {
    const obj = source.objects[id];
    if (!obj || (only && !only.has(id))) continue;
    if (obj.empty ? obj.visible : (obj.visible || shown.has(id)) && hasFaces(obj)) exported.add(id);
  }
  const written = new Set(exported);
  for (const id of exported) for (const ancestor of ancestorsOf(source, id)) written.add(ancestor.id);
  const withChildren = new Set<string>();
  for (const id of written) {
    const parent = parentOf(source, id);
    if (parent) withChildren.add(parent.id);
  }

  const animated = new Set<string>();
  const hidden = new Set<string>();
  const split = new Set<string>();
  const hasVisibleKeys = (id: string) => (own(tracks, id)?.visible?.length ?? 0) > 0;
  for (const id of exported) {
    const obj = source.objects[id];
    if (own(tracks, id)) animated.add(id);
    if (obj.empty) {
      if (hasVisibleKeys(id)) warnings.push(`The visibility keys of the empty "${obj.name}" are not exported: it has no mesh to hide.`);
      continue;
    }
    if (shown.has(id)) hidden.add(id);
    // Hiding writes a scale of 0, which must not reach what is below.
    if (withChildren.has(id) && !hasPieces(source, obj) && (hasVisibleKeys(id) || shown.has(id))) split.add(id);
    if (obj.instances && Object.keys(obj.instances.tracks ?? {}).length > 0) {
      warnings.push(`The animation of single instances in "${obj.name}" is not exported: the set moves as a whole, its instances stay where they are.`);
    }
  }

  // A scale that is not uniform at some frame: a child of a stretched parent is written below its unscaled node.
  const candidates = [...written].filter((id) => !split.has(id) && (withChildren.has(id) || (exported.has(id) && hasPieces(source, source.objects[id]))));
  const frames = new Set<number>([0, frameCount]);
  const watched: string[] = [];
  for (const id of candidates) {
    const keys = [id, ...ancestorsOf(source, id).map((o) => o.id)].flatMap((at) => [own(tracks, at)?.scale, own(tracks, at)?.rotation].flatMap((list) => list ?? []));
    if (keys.length === 0) continue;
    watched.push(id);
    for (const key of keys) if (key.frame <= frameCount) frames.add(key.frame);
  }
  if (watched.length > 0) {
    const base: DocState = { ...source, animation };
    for (const frame of [...frames].sort((a, b) => a - b)) {
      for (const id of watched) {
        const t = worldTransformAt(base, id, frame);
        if (!split.has(id) && (hasZeroScale(t) || !isUniformScale(t.scale))) split.add(id);
      }
    }
  }
  return { nodes: { own: animated, split, hidden }, warnings };
}

/** The warning for formats that cannot hold the animation (the static pose is written), or null if there is none. */
export function animationNotWritten(source: DocState, format: ExportFormat): string | null {
  const animation = source.animation;
  if (!animation) return null;
  const sets = source.order.some((id) => Object.keys(source.objects[id]?.instances?.tracks ?? {}).length > 0);
  if (Object.keys(animation.tracks).length === 0 && animation.camera.length === 0 && !animation.bones && !sets) return null;
  return `${format.toUpperCase()} files cannot hold an animation: the objects are written as they are in the document, not as they move (glb and gltf contain the animation).`;
}

// ---------------------------------------------------------------------------------------------------------
// Quaternions and keys

/** Unit quaternion of Euler XYZ angles in degrees (the same as core/animation.ts and `transformQuaternion`). */
function quatOf(e: Vec3): Quat {
  const h = Math.PI / 360;
  const [c1, c2, c3] = [Math.cos(e[0] * h), Math.cos(e[1] * h), Math.cos(e[2] * h)];
  const [s1, s2, s3] = [Math.sin(e[0] * h), Math.sin(e[1] * h), Math.sin(e[2] * h)];
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}

const dot4 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];

/** The rest transform of a bone relative to its parent (see `boneLocals`): what a bone's pose offset is put on the right of. */
interface Lift {
  position: Vec3;
  rotation: Quat;
}

/** Hamilton product `a * b` of quaternions (x, y, z, w): b first, then a. */
function multiply(a: readonly number[], b: readonly number[]): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** `lift.position + lift.rotation * v`. */
function liftPosition(lift: Lift, v: Vec3): Vec3 {
  const [x, y, z, w] = lift.rotation;
  // v' = v + 2 * cross(q.xyz, cross(q.xyz, v) + w * v)
  const t: Vec3 = [y * v[2] - z * v[1] + w * v[0], z * v[0] - x * v[2] + w * v[1], x * v[1] - y * v[0] + w * v[2]];
  return [
    lift.position[0] + v[0] + 2 * (y * t[2] - z * t[1]),
    lift.position[1] + v[1] + 2 * (z * t[0] - x * t[2]),
    lift.position[2] + v[2] + 2 * (x * t[1] - y * t[0]),
  ];
}

/** The quaternions turned to the side of the one before, so that every loader takes the same way round. */
function sameSide(quats: Quat[]): void {
  for (let i = 1; i < quats.length; i++) {
    if (dot4(quats[i - 1], quats[i]) < 0) quats[i] = [-quats[i][0], -quats[i][1], -quats[i][2], -quats[i][3]];
  }
}

function slerp(a: readonly number[], b: readonly number[], t: number): number[] {
  const dot = dot4(a, b);
  const sign = dot < 0 ? -1 : 1;
  const cos = Math.abs(dot);
  let wa = 1 - t;
  let wb = t;
  if (cos < 0.999999) {
    const angle = Math.acos(cos);
    const sin = Math.sin(angle);
    wa = Math.sin((1 - t) * angle) / sin;
    wb = Math.sin(t * angle) / sin;
  }
  return [0, 1, 2, 3].map((i) => wa * a[i] + wb * sign * b[i]);
}

/**
 * The indices of the samples to keep: both ends, the pinned ones, and every sample that is further from the line (or
 * arc) between its kept neighbours than 1e-7, taken by splitting at the worst one (Ramer, Douglas, Peucker).
 */
function simplify(times: readonly number[], values: readonly (readonly number[])[], quaternion: boolean, pinned: ReadonlySet<number>): number[] {
  const n = times.length;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  for (const i of pinned) keep[i] = 1;
  const deviation = (a: number, b: number, k: number): number => {
    const t = (times[k] - times[a]) / (times[b] - times[a]);
    const expected = quaternion ? slerp(values[a], values[b], t) : values[a].map((v, c) => v + (values[b][c] - v) * t);
    let worst = 0;
    values[k].forEach((v, c) => (worst = Math.max(worst, Math.abs(v - expected[c]) / (quaternion ? 1 : Math.max(1, Math.abs(v))))));
    return worst;
  };
  const stack: [number, number][] = [];
  let from = 0;
  for (let i = 1; i < n; i++) {
    if (!keep[i]) continue;
    if (i - from > 1) stack.push([from, i]);
    from = i;
  }
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    let worst = 0;
    let at = -1;
    for (let k = a + 1; k < b; k++) {
      const d = deviation(a, b, k);
      if (d > worst) [worst, at] = [d, k];
    }
    if (at < 0 || worst <= 1e-7) continue;
    keep[at] = 1;
    if (at - a > 1) stack.push([a, at]);
    if (b - at > 1) stack.push([at, b]);
  }
  return Array.from(keep, (k, i) => (k ? i : -1)).filter((i) => i >= 0);
}

// ---------------------------------------------------------------------------------------------------------
// Channels

interface Written {
  node: number;
  path: 'translation' | 'rotation' | 'scale';
  /** Frames (not yet seconds); strictly increasing. */
  frames: number[];
  /** Flat; three numbers (four for rotations) per key, or three times that for CUBICSPLINE. */
  values: number[];
  interpolation: Interpolation;
}

const PATH = { position: 'translation', rotation: 'rotation', scale: 'scale' } as const;

interface Static {
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
  /** The scale when the object is shown. */
  shown: Vec3;
}

interface Sample {
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
}

interface Job {
  id: string;
  kind: 'hierarchy' | 'inner' | 'piece';
  node: number;
  item: InstanceItem | null;
  wants: Record<Channel, boolean>;
  /** The scale also says whether the object is visible. */
  vis: boolean;
  frames: Set<number>;
  pins: Set<number>;
  samples: Map<number, Sample>;
  /** A bone: its track and what its node is at a frame (`id` is then the armature object). */
  bone?: { track: ObjectTrack; sample(frame: number): Sample };
}

/**
 * Writes the animation of the document as a glTF animation for the nodes of `plan`: null if nothing in it moves. `add`
 * puts accessor data into the binary buffer. Things that cannot be written are added to `warnings`.
 */
export function writeAnimation(
  source: DocState,
  animation: Animation,
  plan: NodePlan,
  add: AccessorSink,
  warnings: string[],
  name = 'Animation',
  removeRootOf?: string,
  removeRootBones?: readonly RootBone[],
): Json | null {
  const { tracks, frameCount: end, fps } = animation;
  const written: Written[] = [];
  const jobs: Job[] = [];

  const staticOf = (index: number): Static => {
    const node = plan.nodes[index] as { translation?: Vec3; rotation?: Quat; scale?: Vec3; extras?: { tessel?: TesselNode } };
    const scale = node.scale ?? UNIT;
    return { position: node.translation ?? [0, 0, 0], rotation: node.rotation ?? [0, 0, 0, 1], scale, shown: node.extras?.tessel?.showScale ?? scale };
  };
  const chainOf = (id: string) => [id, ...ancestorsOf(source, id).map((o) => o.id)];
  const chainHas = (chain: readonly string[], channels: readonly Channel[]) => chain.some((at) => channels.some((channel) => (own(tracks, at)?.[channel]?.length ?? 0) > 0));

  /** Keys of a channel as they are, if a node can have them: its local transform equals the values of the keys. */
  function keyed(track: ObjectTrack, channel: Channel, local: Transform, lift?: Lift): Written | null {
    const keys = track[channel];
    if (!keys || keys.length === 0 || (!holdsBefore(track, channel) && keys[0].frame > 0)) return null;
    const usable = keys.filter((k) => k.frame <= end);
    if (usable.length === 0) return null;
    const last = usable[usable.length - 1];
    const atEnd = last.frame < end;
    // The last usable key keeps a segment of its own only if there is a key after the end; else the value holds.
    const partial = atEnd && keys.length > usable.length;
    const kinds = new Set(usable.slice(0, -1).map((k) => k.interpolation));
    if (partial) kinds.add(last.interpolation);
    let interpolation: Interpolation;
    if (kinds.size === 0) interpolation = 'LINEAR';
    else if (kinds.size === 1 && kinds.has('step')) interpolation = 'STEP';
    else if (kinds.size === 1 && kinds.has('linear')) interpolation = 'LINEAR';
    else if (channel !== 'rotation' && !kinds.has('step')) interpolation = 'CUBICSPLINE';
    else return null;
    // The eased part of a segment that the end cuts off has a slope there that is not known to the keys.
    if (interpolation === 'CUBICSPLINE' && partial && last.interpolation === 'smooth') return null;
    const at = (frame: number) => evaluateTrack(track, local, true, frame).transform[channel];
    const frames = usable.map((k) => k.frame);
    // A bone: its node is `rest local * pose`, so positions get the rest translation and turn by the rest rotation (exact for keys).
    const lifted = (v: Vec3): Vec3 => (lift && channel === 'position' ? liftPosition(lift, v) : v);
    const quat = (e: Vec3): Quat => (lift ? multiply(lift.rotation, quatOf(e)) : quatOf(e));
    const vectors: Vec3[] = usable.map((k) => lifted(k.value));
    if (atEnd) {
      frames.push(end);
      vectors.push(lifted(at(end)));
    }
    if (channel === 'rotation') {
      const quats = vectors.map(quat);
      if (interpolation === 'LINEAR') {
        sameSide(quats);
        // About 180 degrees apart: which way round is up to the loader. A key in between makes it the way of the document.
        for (let i = quats.length - 2; i >= 0; i--) {
          if (Math.abs(dot4(quats[i], quats[i + 1])) >= OPPOSITE) continue;
          const middle = (frames[i] + frames[i + 1]) / 2;
          const q = quat(at(middle));
          if (dot4(quats[i], q) < 0) q.forEach((v, c) => (q[c] = -v));
          frames.splice(i + 1, 0, middle);
          quats.splice(i + 1, 0, q);
        }
      }
      return { node: -1, path: 'rotation', frames, values: quats.flat(), interpolation };
    }
    let values = vectors.flat();
    if (interpolation === 'CUBICSPLINE') {
      if (frames.length < 2) interpolation = 'LINEAR';
      else {
        // Tangents are per second. A smooth segment starts and ends at rest; a line has its slope.
        const slope = (i: number) => vectors[i + 1].map((v, c) => (v - vectors[i][c]) / ((frames[i + 1] - frames[i]) / fps));
        const kindAt = (i: number) => (i < usable.length - 1 ? usable[i].interpolation : partial ? last.interpolation : 'step');
        values = vectors.flatMap((v, i) => [...(i > 0 && kindAt(i - 1) === 'linear' ? slope(i - 1) : [0, 0, 0]), ...v, ...(i < vectors.length - 1 && kindAt(i) === 'linear' ? slope(i) : [0, 0, 0])]);
      }
    }
    return { node: -1, path: PATH[channel], frames, values, interpolation };
  }

  /** Visibility as the scale of a node that is not otherwise animated: the scale when shown, or 0, STEP. Null if it never differs from the node. */
  function visibility(track: ObjectTrack | undefined, visible: boolean, node: number): Written | null {
    const stat = staticOf(node);
    const keys = track?.visible ?? [];
    const usable = keys.filter((k) => k.frame <= end);
    const frames: number[] = [];
    const states: boolean[] = [];
    if (keys.length === 0 || (!holdsBefore(track, 'visible') && keys[0].frame > 0) || usable.length === 0) {
      frames.push(0);
      states.push(keys.length > 0 && usable.length === 0 && holdsBefore(track, 'visible') ? keys[0].value : visible);
    }
    for (const key of usable) {
      frames.push(key.frame);
      states.push(key.value);
    }
    if (frames[frames.length - 1] < end) {
      frames.push(end);
      states.push(states[states.length - 1]);
    }
    const values = states.flatMap((on) => (on ? stat.shown : [0, 0, 0]));
    if (values.every((v, i) => v === stat.scale[i % 3])) return null;
    return { node, path: 'scale', frames, values, interpolation: 'STEP' };
  }

  const itemOf = (obj: SceneObject, itemId: string): InstanceItem | null => {
    if (!obj.instances) return null;
    const rest = itemId.slice(obj.id.length + 1);
    return obj.instances.items.find((item) => item.id === rest || item.id === rest.replace(/\/\d+$/, '')) ?? null;
  };

  const direct = (id: string, channel: Channel, track: ObjectTrack, local: Transform, node: number) => {
    const found = keyed(track, channel, local);
    return found ? { ...found, node } : null;
  };

  for (const [id, on] of plan.objects) {
    const obj = source.objects[id];
    const track = own(tracks, id);
    const parent = parentOf(source, id);
    const chain = chainOf(id);
    const motion = chainHas(chain, CHANNELS);
    const eligible = !parent || (inheritsScale(obj) && !plan.objects.get(parent.id)?.split);
    const hasMesh = on.mesh !== null || on.pieces.length > 0;
    const hasVis = hasMesh && ((track?.visible?.length ?? 0) > 0 || !obj.visible);
    const local = localOf(source, obj);
    const job = (kind: Job['kind'], node: number, item: InstanceItem | null = null): Job => {
      const made: Job = { id, kind, node, item, wants: { position: false, rotation: false, scale: false }, vis: false, frames: new Set(), pins: new Set(), samples: new Map() };
      jobs.push(made);
      return made;
    };

    // The hierarchy node: position and rotation, and the scale unless it is apart from it.
    const kinds: Record<Channel, 'static' | 'direct' | 'sampled'> = { position: 'static', rotation: 'static', scale: 'static' };
    for (const channel of CHANNELS) {
      if (!motion || (channel === 'scale' && on.split)) continue;
      const keys = track?.[channel];
      if (!eligible) kinds[channel] = 'sampled';
      else if (keys && keys.length > 0) {
        const found = direct(id, channel, track!, local, on.node);
        if (found && !(channel === 'scale' && hasVis && on.mesh === on.node)) {
          kinds[channel] = 'direct';
          written.push(found);
        } else kinds[channel] = 'sampled';
      }
    }
    // What the scale of a split object is relative to the node of its parent: 1 / the scale of the parent.
    if (on.split && motion && (!eligible || (parent && chainHas(chainOf(parent.id), ['scale'])))) kinds.scale = 'sampled';
    const hierarchy = job('hierarchy', on.node);
    for (const channel of CHANNELS) hierarchy.wants[channel] = kinds[channel] === 'sampled';
    if (hasVis && on.mesh === on.node) {
      if (kinds.scale === 'sampled') hierarchy.vis = true;
      else {
        const found = visibility(track, obj.visible, on.node);
        if (found) written.push(found);
      }
    }

    // The node with the scale of a split object, which is also what hides it.
    if (on.mesh !== null && on.mesh !== on.node) {
      const inner = job('inner', on.mesh);
      let kind: 'static' | 'direct' | 'sampled' = 'static';
      if (!parent) {
        if (track?.scale?.length) {
          const found = direct(id, 'scale', track, local, on.mesh);
          if (found && !hasVis) written.push(found);
          kind = found && !hasVis ? 'direct' : 'sampled';
        }
      } else if (chainHas(chain, ['scale', 'rotation'])) kind = 'sampled';
      inner.wants.scale = kind === 'sampled';
      inner.vis = hasVis && kind === 'sampled';
      if (hasVis && kind === 'static') {
        const found = visibility(track, obj.visible, on.mesh);
        if (found) written.push(found);
      }
    }

    // Pieces: their place relative to the node of the object only changes with a scale that is apart from it.
    const varies = on.split && chainHas(chain, ['scale', 'rotation']);
    for (const piece of on.pieces) {
      if (varies) {
        const made = job('piece', piece.node, itemOf(obj, piece.itemId));
        made.wants = { position: true, rotation: true, scale: true };
        made.vis = hasVis;
      } else if (hasVis) {
        const found = visibility(track, obj.visible, piece.node);
        if (found) written.push(found);
      }
    }
  }

  // --- Bones: the nodes of the joints. A pose offset sits on the right of the rest transform of the bone, so keys stay keys -----
  for (const [armatureId, boneNodes] of plan.boneNodes) {
    const bones = boneTracksOf(animation, armatureId);
    const armature = own(source.objects, armatureId)?.armature;
    if (!bones || !armature) continue;
    const locals = boneLocals(armature);
    armature.bones.forEach((bone, i) => {
      const track = own(bones, bone.id);
      const node = boneNodes.get(bone.id);
      if (!track || node === undefined) return;
      const lift = locals[i];
      const base = armature.pose ? own(armature.pose, bone.id) : undefined;
      const local: Transform = { position: base?.position ?? [0, 0, 0], rotation: base?.rotation ?? [0, 0, 0], scale: base?.scale ?? UNIT };
      const job: Job = {
        id: armatureId,
        kind: 'hierarchy',
        node,
        item: null,
        wants: { position: false, rotation: false, scale: false },
        vis: false,
        frames: new Set(),
        pins: new Set(),
        samples: new Map(),
        bone: {
          track,
          sample(frame) {
            const pose = bonePoseAt(track, base, frame);
            return { position: liftPosition(lift, pose?.position ?? [0, 0, 0]), rotation: multiply(lift.rotation, quatOf(pose?.rotation ?? [0, 0, 0])), scale: pose?.scale ?? UNIT };
          },
        },
      };
      for (const channel of CHANNELS) {
        if (!track[channel]?.length) continue;
        const found = keyed(track, channel, local, lift);
        if (found) written.push({ ...found, node });
        else job.wants[channel] = true;
      }
      if (job.wants.position || job.wants.rotation || job.wants.scale) jobs.push(job);
    });
    if (armature.bones.some((bone) => armature.bones.some((b) => b.parentId === bone.id) && (own(bones, bone.id)?.scale ?? []).some((k) => !isUniformScale(k.value)))) {
      warnings.push(`Bones of "${source.objects[armatureId].name}" are keyed with a scale that is not uniform and have bones below them: that chain can shear, and tools that cannot shear show it differently.`);
    }
  }
  for (const armatureId of Object.keys(animation.bones ?? {})) {
    if (own(source.objects, armatureId)?.armature && !plan.boneNodes.has(armatureId)) {
      warnings.push(`The keys of the bones of "${source.objects[armatureId].name}" are not exported: the armature has no node in the file (it is hidden, not selected for the export, or nothing that is written is bound to it or attached to it).`);
    }
  }

  // --- Sampling -----------------------------------------------------------------------------------------
  const live = jobs.filter((j) => j.wants.position || j.wants.rotation || j.wants.scale);
  let values = 0;
  for (const j of live) {
    const chain = j.bone ? [] : chainOf(j.id);
    for (let f = 0; f <= end; f++) j.frames.add(f);
    const jump = (frame: number) => {
      if (frame < 1 || frame > end) return;
      j.frames.add(frame - JUMP);
      j.pins.add(frame - JUMP).add(frame);
    };
    for (const track of j.bone ? [j.bone.track] : chain.flatMap((at) => own(tracks, at) ?? [])) {
      for (const channel of CHANNELS) {
        const keys = track[channel];
        if (!keys || keys.length === 0) continue;
        keys.forEach((key, i) => i < keys.length - 1 && key.interpolation === 'step' && jump(keys[i + 1].frame));
        if (!holdsBefore(track, channel)) jump(keys[0].frame);
      }
    }
    if (j.vis) for (const key of own(tracks, j.id)?.visible ?? []) jump(key.frame);
    values += j.frames.size * ((j.wants.position ? 3 : 0) + (j.wants.rotation ? 4 : 0) + (j.wants.scale ? 3 : 0));
  }
  if (values > MAX_SAMPLED_VALUES) {
    throw new Error(
      `The animation "${name}" has to be written frame by frame (${values} values; at most ${MAX_SAMPLED_VALUES} are allowed): it moves objects below parents that are stretched, smooth rotations or visibility together with scale. Shorten it (anim.set_range), animate fewer objects, or export without animations.`,
    );
  }

  // Only what a job depends on is evaluated at a frame: its object and the ones above it, not the whole document.
  const base: DocState = { ...source, animation };
  const worldAt = (id: string, frame: number) => worldTransformAt(base, id, frame);
  const frameOf = (id: string, frame: number): Transform => (plan.objects.get(id)?.split ? { ...worldAt(id, frame), scale: UNIT } : worldAt(id, frame));
  function sample(j: Job, frame: number): Sample {
    if (j.bone) return j.bone.sample(frame);
    const obj = source.objects[j.id];
    const track = own(tracks, j.id);
    let t: Transform;
    if (j.kind === 'inner') t = { position: [0, 0, 0], rotation: [0, 0, 0], scale: worldAt(j.id, frame).scale };
    else if (j.kind === 'piece') t = localTransform(frameOf(j.id, frame), j.item ? combine(worldAt(j.id, frame), j.item) : worldAt(j.id, frame));
    else {
      const parent = parentOf(source, j.id);
      t = parent ? localTransform(frameOf(parent.id, frame), frameOf(j.id, frame)) : frameOf(j.id, frame);
    }
    const visible = j.vis && track ? evaluateTrack(track, obj.transform, obj.visible, frame).visible : obj.visible;
    return { position: t.position, rotation: quatOf(t.rotation), scale: j.vis && !visible ? [0, 0, 0] : t.scale };
  }
  const sorted = (j: Job) => [...j.samples.keys()].sort((a, b) => a - b);
  for (const j of live) {
    for (const frame of j.frames) j.samples.set(frame, sample(j, frame));
    // Rotations about 180 degrees apart from one sample to the next: sampled again in between.
    for (let round = 0; j.wants.rotation && round < 4; round++) {
      const frames = sorted(j);
      const quats = frames.map((f) => [...j.samples.get(f)!.rotation] as Quat);
      sameSide(quats);
      const middles: number[] = [];
      for (let i = 0; i + 1 < frames.length; i++) {
        if (Math.abs(dot4(quats[i], quats[i + 1])) < OPPOSITE && frames[i + 1] - frames[i] > 0.02) middles.push((frames[i] + frames[i + 1]) / 2);
      }
      if (middles.length === 0) break;
      for (const frame of middles) j.samples.set(frame, sample(j, frame));
    }
  }

  const same = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * Math.max(1, Math.abs(b[i])));
  for (const j of live) {
    const frames = sorted(j);
    const samples = frames.map((f) => j.samples.get(f)!);
    const quats = samples.map((s) => [...s.rotation] as Quat);
    sameSide(quats);
    const pinned = new Set<number>();
    frames.forEach((f, i) => j.pins.has(f) && pinned.add(i));
    const stat = staticOf(j.node);
    for (const channel of CHANNELS) {
      if (!j.wants[channel]) continue;
      const column = channel === 'rotation' ? quats : samples.map((s) => s[channel]);
      // A rotation and its negative are the same.
      const unchanged = column.every((v) => (channel === 'rotation' ? 1 - Math.abs(dot4(v, stat.rotation)) < 1e-12 : same(v, stat[channel])));
      if (unchanged) continue;
      const kept = simplify(frames, column, channel === 'rotation', pinned);
      written.push({ node: j.node, path: PATH[channel], frames: kept.map((i) => frames[i]), values: kept.flatMap((i) => column[i]), interpolation: 'LINEAR' });
    }
  }

  // --- Root motion: X and Z of the root bone (in armature space) or of the root object out of its translation (gltfRootMotion.ts)
  const removed = removeRootOf !== undefined ? takeOutRootMotion(source, plan, removeRootOf, written, warnings) : removeRootBones && removeRootBones.length > 0 ? takeOutBoneRootMotion(source, animation, plan, removeRootBones, written, warnings) : null;

  // --- Accessors ----------------------------------------------------------------------------------------
  const samplers: Json[] = [];
  const channels: Json[] = [];
  const size = { translation: 3, rotation: 4, scale: 3 } as const;
  const rootTimes: number[] = [];
  const rootOffsets: [number, number][] = [];
  for (const w of written) {
    const per = size[w.path] * (w.interpolation === 'CUBICSPLINE' ? 3 : 1);
    // Seconds as float32 must still increase.
    const times: number[] = [];
    const values: number[] = [];
    w.frames.forEach((frame, i) => {
      const time = Math.fround(frame / fps);
      if (times.length > 0 && time <= times[times.length - 1]) return;
      times.push(time);
      values.push(...w.values.slice(i * per, (i + 1) * per));
      if (removed && w === removed.channel) {
        rootTimes.push(time);
        rootOffsets.push(removed.motion.offsets[i]);
      }
    });
    const input = add(new Float32Array(times), 'SCALAR', true);
    const output = add(new Float32Array(values), w.path === 'rotation' ? 'VEC4' : 'VEC3', false);
    channels.push({ sampler: samplers.push({ input, output, interpolation: w.interpolation }) - 1, target: { node: w.node, path: w.path } });
  }
  if (channels.length === 0) {
    if (Object.keys(tracks).length > 0) warnings.push('The animation has keys, but nothing in it moves a visible object, so no animation was written.');
    return null;
  }
  const extras = removed ? { extras: { tessel: { rootMotion: { object: removed.object, ...(removed.bone !== undefined ? { bone: removed.bone } : {}), node: removed.node, axes: 'xz', interpolation: removed.channel.interpolation, times: rootTimes, offsets: rootOffsets } } } } : {};
  return { name, samplers, channels, ...extras };
}

/**
 * `rootMotion: 'remove'`: takes X and Z out of the translation channel of the root object's node, if it has one (a root
 * that does not move writes nothing). Warns for a root that is not written or has a parent (not supported: its movement
 * in the world is not its own translation). Returns the changed channel and what was removed.
 */
function takeOutRootMotion(source: DocState, plan: NodePlan, id: string, written: Written[], warnings: string[]): { channel: Written; motion: RemovedMotion; node: number; object: string; bone?: string } | null {
  const on = plan.objects.get(id);
  const obj = own(source.objects, id);
  if (!obj) {
    warnings.push('rootMotion "remove": the root object does not exist, so the movement is written as animated.');
    return null;
  }
  if (parentOf(source, id)) {
    warnings.push(`rootMotion "remove": the root object "${obj.name}" has a parent; only a root without a parent is supported, so its movement is written as animated.`);
    return null;
  }
  if (!on) {
    // An object without a node of its own does not move; a hidden one is not exported at all.
    if (!obj.visible) warnings.push(`rootMotion "remove": the root object "${obj.name}" is not part of the export, so the movement is written as animated.`);
    return null;
  }
  const channel = written.find((w) => w.node === on.node && w.path === 'translation');
  return channel ? { channel, motion: removeHorizontalMotion(channel), node: on.node, object: obj.name } : null;
}

/**
 * `rootMotion: 'remove'` for the root bone of an armature: X and Z of its translation channel go, in ARMATURE space (a root
 * bone's node is relative to the armature node, so its translation is where its head stands there). Only a bone without a
 * parent bone can be the root; the first armature with a root bone that is written is handled, the others are named in a warning.
 */
function takeOutBoneRootMotion(source: DocState, animation: Animation, plan: NodePlan, roots: readonly RootBone[], written: Written[], warnings: string[]) {
  const usable = roots.filter((root) => plan.boneNodes.has(root.armatureId));
  for (const root of roots) {
    if (!usable.includes(root)) warnings.push(`rootMotion "remove": the armature "${source.objects[root.armatureId].name}" has a root bone but has no node in the file, so its movement is written as animated.`);
  }
  const [first, ...others] = usable;
  if (!first) return null;
  if (others.length > 0) warnings.push(`rootMotion "remove": only the root bone of "${source.objects[first.armatureId].name}" is handled; the armatures ${others.map((o) => `"${source.objects[o.armatureId].name}"`).join(', ')} keep their movement.`);
  const armature = source.objects[first.armatureId];
  const bone = armature.armature!.bones.find((b) => b.id === first.boneId)!;
  const node = plan.boneNodes.get(first.armatureId)!.get(first.boneId);
  // Only the bone is handled: moving the armature object (or something above it) sideways stays in the file.
  const moves = [first.armatureId, ...ancestorsOf(source, first.armatureId).map((o) => o.id)].some((at) => {
    const keys = own(animation.tracks, at)?.position ?? [];
    return keys.some((k) => k.value[0] !== keys[0].value[0] || k.value[2] !== keys[0].value[2]);
  });
  if (moves) warnings.push(`rootMotion "remove": "${armature.name}" or an object above it moves in X or Z with keys of its own; only the root bone's movement is removed, the movement of the object stays in the file.`);
  const channel = node === undefined ? undefined : written.find((w) => w.node === node && w.path === 'translation');
  return channel && node !== undefined ? { channel, motion: removeHorizontalMotion(channel), node, object: armature.name, bone: bone.name } : null;
}
