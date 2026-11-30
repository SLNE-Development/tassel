// Figures (8.4): a character made of rigid body parts (ordinary objects of the document) moved by a joint
// hierarchy, with a pose library, facial expressions, props in hand slots and outfits (material sets).
// Pure: the figure.* commands turn the transforms computed here into object transforms or animation keys.
import { createPrimitive } from '../mesh/primitives';
import { apply3, eulerMatrix, matrixEuler, multiply3, roundVec3, type Mat3 } from '../transformMath';
import type { PolyMesh, Transform, Vec3 } from '../types';
import type { FigurePart, FigureRig } from './types';

/** A joint of the skeleton: its parent and its pivot in rest space (1.8 m figure, origin between the feet, facing +Z). */
export interface JointDef {
  readonly parent: string | null;
  readonly pivot: Vec3;
}

/** The skeleton, parents before children. The figure's right side is -X (it faces +Z). */
export const JOINTS: Readonly<Record<string, JointDef>> = {
  root: { parent: null, pivot: [0, 0.95, 0] },
  spine: { parent: 'root', pivot: [0, 1.0, 0] },
  neck: { parent: 'spine', pivot: [0, 1.5, 0] },
  shoulder_l: { parent: 'spine', pivot: [0.2, 1.42, 0] },
  elbow_l: { parent: 'shoulder_l', pivot: [0.2, 1.14, 0] },
  hand_l: { parent: 'elbow_l', pivot: [0.2, 0.88, 0] },
  shoulder_r: { parent: 'spine', pivot: [-0.2, 1.42, 0] },
  elbow_r: { parent: 'shoulder_r', pivot: [-0.2, 1.14, 0] },
  hand_r: { parent: 'elbow_r', pivot: [-0.2, 0.88, 0] },
  hip_l: { parent: 'root', pivot: [0.1, 0.9, 0] },
  knee_l: { parent: 'hip_l', pivot: [0.1, 0.5, 0] },
  ankle_l: { parent: 'knee_l', pivot: [0.1, 0.09, 0] },
  hip_r: { parent: 'root', pivot: [-0.1, 0.9, 0] },
  knee_r: { parent: 'hip_r', pivot: [-0.1, 0.5, 0] },
  ankle_r: { parent: 'knee_r', pivot: [-0.1, 0.09, 0] },
};
export const jointNames = Object.keys(JOINTS);

interface PartDef {
  joint: string;
  center: Vec3;
  size: Vec3;
  slot: string;
}

/** Body parts: boxes in rest space. */
export const BODY_PARTS: Readonly<Record<string, PartDef>> = {
  pelvis: { joint: 'root', center: [0, 0.92, 0], size: [0.34, 0.16, 0.2], slot: 'pants' },
  torso: { joint: 'spine', center: [0, 1.22, 0], size: [0.38, 0.46, 0.22], slot: 'shirt' },
  head: { joint: 'neck', center: [0, 1.64, 0], size: [0.24, 0.28, 0.24], slot: 'skin' },
  hair: { joint: 'neck', center: [0, 1.79, -0.01], size: [0.26, 0.06, 0.26], slot: 'hair' },
  eye_l: { joint: 'neck', center: [0.055, 1.67, 0.121], size: [0.04, 0.04, 0.02], slot: 'eye' },
  eye_r: { joint: 'neck', center: [-0.055, 1.67, 0.121], size: [0.04, 0.04, 0.02], slot: 'eye' },
  brow_l: { joint: 'neck', center: [0.055, 1.715, 0.122], size: [0.06, 0.015, 0.02], slot: 'hair' },
  brow_r: { joint: 'neck', center: [-0.055, 1.715, 0.122], size: [0.06, 0.015, 0.02], slot: 'hair' },
  nose: { joint: 'neck', center: [0, 1.63, 0.13], size: [0.03, 0.05, 0.03], slot: 'skin' },
  mouth: { joint: 'neck', center: [0, 1.575, 0.121], size: [0.08, 0.02, 0.02], slot: 'mouth' },
  upper_arm_l: { joint: 'shoulder_l', center: [0.2, 1.28, 0], size: [0.1, 0.28, 0.1], slot: 'shirt' },
  forearm_l: { joint: 'elbow_l', center: [0.2, 1.01, 0], size: [0.09, 0.26, 0.09], slot: 'skin' },
  hand_l: { joint: 'hand_l', center: [0.2, 0.83, 0], size: [0.08, 0.1, 0.06], slot: 'skin' },
  upper_arm_r: { joint: 'shoulder_r', center: [-0.2, 1.28, 0], size: [0.1, 0.28, 0.1], slot: 'shirt' },
  forearm_r: { joint: 'elbow_r', center: [-0.2, 1.01, 0], size: [0.09, 0.26, 0.09], slot: 'skin' },
  hand_r: { joint: 'hand_r', center: [-0.2, 0.83, 0], size: [0.08, 0.1, 0.06], slot: 'skin' },
  thigh_l: { joint: 'hip_l', center: [0.1, 0.7, 0], size: [0.14, 0.4, 0.15], slot: 'pants' },
  shin_l: { joint: 'knee_l', center: [0.1, 0.3, 0], size: [0.12, 0.4, 0.13], slot: 'pants' },
  foot_l: { joint: 'ankle_l', center: [0.1, 0.04, 0.04], size: [0.12, 0.08, 0.26], slot: 'shoes' },
  thigh_r: { joint: 'hip_r', center: [-0.1, 0.7, 0], size: [0.14, 0.4, 0.15], slot: 'pants' },
  shin_r: { joint: 'knee_r', center: [-0.1, 0.3, 0], size: [0.12, 0.4, 0.13], slot: 'pants' },
  foot_r: { joint: 'ankle_r', center: [-0.1, 0.04, 0.04], size: [0.12, 0.08, 0.26], slot: 'shoes' },
};

export type Pose = Readonly<Record<string, Vec3>>;

/**
 * The pose library: joint rotations (Euler XYZ degrees, in the parent's frame). Conventions: -X swings
 * arms and legs forward, +X bends knees back, +Z lifts the left arm/leg sideways, -Z the right one.
 */
export const POSES: Readonly<Record<string, Pose>> = {
  stehen: {},
  gehen: { hip_l: [-25, 0, 0], knee_l: [8, 0, 0], hip_r: [20, 0, 0], knee_r: [28, 0, 0], shoulder_l: [18, 0, 3], shoulder_r: [-22, 0, -3], elbow_l: [-8, 0, 0], elbow_r: [-20, 0, 0] },
  gehen2: { hip_r: [-25, 0, 0], knee_r: [8, 0, 0], hip_l: [20, 0, 0], knee_l: [28, 0, 0], shoulder_r: [18, 0, -3], shoulder_l: [-22, 0, 3], elbow_r: [-8, 0, 0], elbow_l: [-20, 0, 0] },
  jubeln: { shoulder_l: [0, 0, 155], shoulder_r: [0, 0, -155], elbow_l: [0, 0, 15], elbow_r: [0, 0, -15], spine: [-6, 0, 0], neck: [-12, 0, 0] },
  winken: { shoulder_r: [0, 0, -100], elbow_r: [0, 0, -75], hand_r: [0, 0, -10], neck: [0, -10, 0] },
  bein_heben: { hip_l: [0, 0, 50], knee_l: [25, 0, 0], spine: [0, 0, -8], shoulder_r: [0, 0, -20] },
  kaffee_trinken: { shoulder_r: [-35, 0, -12], elbow_r: [-115, 0, 0], hand_r: [-10, 0, 0], neck: [-12, 0, 0] },
  zeigen: { shoulder_r: [-85, 0, 0], neck: [0, -8, 0] },
};

/** Changes of face parts: offset (m), extra rotation (deg) and scale factor. */
interface FaceChange {
  offset?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
}

export const EXPRESSIONS: Readonly<Record<string, Readonly<Record<string, FaceChange>>>> = {
  neutral: {},
  freude: { mouth: { scale: [1.4, 1.8, 1], offset: [0, 0.002, 0] }, brow_l: { offset: [0, 0.01, 0] }, brow_r: { offset: [0, 0.01, 0] } },
  traurig: { mouth: { scale: [0.8, 0.8, 1], offset: [0, -0.008, 0] }, brow_l: { rotation: [0, 0, -15] }, brow_r: { rotation: [0, 0, 15] } },
  wuetend: { mouth: { scale: [1.1, 0.6, 1] }, brow_l: { rotation: [0, 0, 22], offset: [0, -0.008, 0] }, brow_r: { rotation: [0, 0, -22], offset: [0, -0.008, 0] } },
  ueberrascht: { mouth: { scale: [0.6, 2.6, 1], offset: [0, -0.006, 0] }, eye_l: { scale: [1.3, 1.3, 1] }, eye_r: { scale: [1.3, 1.3, 1] }, brow_l: { offset: [0, 0.02, 0] }, brow_r: { offset: [0, 0.02, 0] } },
  zwinkern: { eye_l: { scale: [1.1, 0.15, 1] }, mouth: { scale: [1.25, 1.2, 1] } },
};

/** Outfits: a colour per material slot. */
export const OUTFITS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  alltag: { skin: '#f1c7a1', hair: '#4a3020', shirt: '#3b7dd8', pants: '#2f3b52', shoes: '#5a3b22', eye: '#1b1b1b', mouth: '#8c2b2b' },
  anzug: { skin: '#f1c7a1', hair: '#2a2a2a', shirt: '#2b2b30', pants: '#2b2b30', shoes: '#111111', eye: '#1b1b1b', mouth: '#8c2b2b' },
  post: { skin: '#e8b88f', hair: '#6b4a2b', shirt: '#f2c500', pants: '#1f3c88', shoes: '#222222', eye: '#1b1b1b', mouth: '#8c2b2b' },
  arbeiter: { skin: '#d9a77f', hair: '#3a2a1c', shirt: '#ff7a00', pants: '#3d4a2c', shoes: '#3b2a1a', eye: '#1b1b1b', mouth: '#8c2b2b' },
  rentner: { skin: '#f0cdb0', hair: '#d8d8d8', shirt: '#8a9a6b', pants: '#6b5a48', shoes: '#4a3a2a', eye: '#1b1b1b', mouth: '#8c2b2b' },
};
export const outfitSlots = ['skin', 'hair', 'shirt', 'pants', 'shoes', 'eye', 'mouth'] as const;

/** Slots props attach to: the joint and the point (rest space) the prop is held at. */
export const PROP_SLOTS: Readonly<Record<string, { joint: string; at: Vec3 }>> = {
  hand_r: { joint: 'hand_r', at: [-0.2, 0.8, 0] },
  hand_l: { joint: 'hand_l', at: [0.2, 0.8, 0] },
};

interface PropPart {
  mesh: PolyMesh;
  /** Offset from the slot point, rest space. */
  offset: Vec3;
  rotation: Vec3;
  color: string;
}

const box = (x: number, y: number, z: number) => createPrimitive('cube', { dimensions: [x, y, z] });
const cylinder = (radius: number, height: number) => createPrimitive('cylinder', { radius, height, segments: 14 });

/** Simple generated props, held forward (+Z) in the hand. */
export const PROPS: Readonly<Record<string, () => PropPart[]>> = {
  tasse: () => [
    { mesh: cylinder(0.04, 0.09), offset: [0, 0.03, 0.06], rotation: [0, 0, 0], color: '#f4f4f4' },
    { mesh: box(0.015, 0.05, 0.035), offset: [0.045, 0.03, 0.06], rotation: [0, 0, 0], color: '#f4f4f4' },
  ],
  kettensaege: () => [
    { mesh: box(0.12, 0.14, 0.28), offset: [0, -0.02, 0.1], rotation: [0, 0, 0], color: '#ff6a00' },
    { mesh: box(0.02, 0.07, 0.46), offset: [0, -0.03, 0.46], rotation: [0, 0, 0], color: '#9aa0a6' },
  ],
  brief: () => [{ mesh: box(0.16, 0.11, 0.006), offset: [0, 0.04, 0.05], rotation: [0, 0, 0], color: '#fafafa' }],
  massband: () => [
    { mesh: cylinder(0.04, 0.03), offset: [0, 0, 0.05], rotation: [90, 0, 0], color: '#ffd200' },
    { mesh: box(0.02, 0.004, 0.4), offset: [0, -0.02, 0.27], rotation: [0, 0, 0], color: '#ffe55c' },
  ],
};
export const propKinds = Object.keys(PROPS);

/** A mesh for a body part (a box). */
export function bodyPartMesh(name: string): PolyMesh {
  const size = BODY_PARTS[name].size;
  return box(size[0], size[1], size[2]);
}

/** Global rotation and position of every joint for a pose. */
function jointFrames(fig: Pick<FigureRig, 'origin' | 'heading' | 'scale'>, pose: Pose): Map<string, { r: Mat3; t: Vec3 }> {
  const frames = new Map<string, { r: Mat3; t: Vec3 }>();
  const s = fig.scale;
  const heading = eulerMatrix([0, fig.heading, 0]);
  for (const [name, joint] of Object.entries(JOINTS)) {
    const local = eulerMatrix(pose[name] ?? [0, 0, 0]);
    if (joint.parent === null) {
      const p = apply3(heading, joint.pivot.map((v) => v * s));
      frames.set(name, { r: multiply3(heading, local), t: [fig.origin[0] + p[0], fig.origin[1] + p[1], fig.origin[2] + p[2]] });
    } else {
      const parent = frames.get(joint.parent)!;
      const from = JOINTS[joint.parent].pivot;
      const d = apply3(parent.r, [(joint.pivot[0] - from[0]) * s, (joint.pivot[1] - from[1]) * s, (joint.pivot[2] - from[2]) * s]);
      frames.set(name, { r: multiply3(parent.r, local), t: [parent.t[0] + d[0], parent.t[1] + d[1], parent.t[2] + d[2]] });
    }
  }
  return frames;
}

/** The world transform of every part (by part name) for a pose and an expression. */
export function figureTransforms(fig: FigureRig, pose: Pose = fig.pose, expression: string = fig.expression): Record<string, Transform> {
  const frames = jointFrames(fig, pose);
  const face = EXPRESSIONS[expression] ?? {};
  const s = fig.scale;
  const out: Record<string, Transform> = {};
  for (const [name, part] of Object.entries(fig.parts)) {
    const frame = frames.get(part.joint);
    if (!frame) continue;
    const change = face[name] ?? {};
    const offset = change.offset ?? [0, 0, 0];
    const pivot = JOINTS[part.joint].pivot;
    const local = [(part.center[0] + offset[0] - pivot[0]) * s, (part.center[1] + offset[1] - pivot[1]) * s, (part.center[2] + offset[2] - pivot[2]) * s];
    const p = apply3(frame.r, local);
    let r = multiply3(frame.r, eulerMatrix(part.rotation));
    if (change.rotation) r = multiply3(r, eulerMatrix(change.rotation));
    const k = change.scale ?? [1, 1, 1];
    out[name] = {
      position: roundVec3([frame.t[0] + p[0], frame.t[1] + p[1], frame.t[2] + p[2]]),
      rotation: matrixEuler(r),
      scale: roundVec3([part.scale[0] * k[0] * s, part.scale[1] * k[1] * s, part.scale[2] * k[2] * s]),
    };
  }
  return out;
}

/** Joint angles between two poses: a linear blend (k = 0: `from`, 1: `to`) of every joint either pose sets. */
export function blendPose(from: Pose, to: Pose, k: number): Record<string, Vec3> {
  const out: Record<string, Vec3> = {};
  for (const joint of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const a = from[joint] ?? [0, 0, 0];
    const b = to[joint] ?? [0, 0, 0];
    const v = roundVec3([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
    if (v.some((x) => x !== 0)) out[joint] = v;
  }
  return out;
}

/** The parts of a new figure (object ids are filled in by the command). */
export function figureBodyParts(): Record<string, Omit<FigurePart, 'objectId'>> {
  const out: Record<string, Omit<FigurePart, 'objectId'>> = {};
  for (const [name, def] of Object.entries(BODY_PARTS)) out[name] = { joint: def.joint, center: def.center, rotation: [0, 0, 0], scale: [1, 1, 1], slot: def.slot };
  return out;
}

/** The parts of a prop in a slot, in rest space, with their meshes and colours. */
export function propParts(kind: string, slot: string): { name: string; part: Omit<FigurePart, 'objectId'>; mesh: PolyMesh; color: string }[] {
  const make = PROPS[kind];
  const at = PROP_SLOTS[slot];
  if (!make) throw new Error(`Unknown prop "${kind}". Props: ${propKinds.join(', ')}`);
  if (!at) throw new Error(`Unknown prop slot "${slot}". Slots: ${Object.keys(PROP_SLOTS).join(', ')}`);
  return make().map((p, i) => ({
    name: `prop:${slot}:${i}`,
    part: { joint: at.joint, center: [at.at[0] + p.offset[0], at.at[1] + p.offset[1], at.at[2] + p.offset[2]], rotation: p.rotation, scale: [1, 1, 1], slot: 'prop' },
    mesh: p.mesh,
    color: p.color,
  }));
}

/** Looks up a pose by name (case-insensitive, umlauts and spaces tolerated). */
export function findPose(name: string): Pose | null {
  const key = name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[\s-]+/g, '_');
  return POSES[key] ?? null;
}
