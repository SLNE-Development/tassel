// Reading the rig fields of untrusted project files (`armature`, `skin`), leniently: what makes no sense is repaired or
// left out, nothing here rejects a file. Weights have their own reader (core/fileFormat.ts `readWeights`). DOM-free.
import type { Armature, Bone, BonePose, SceneObject, Vec3 } from '../types';
import { parentsFirst } from './model';

const MAX_BONES = 10_000;

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const record = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** Control (Cc), format (Cf: bidi overrides, zero-width, BOM) and line / paragraph separator characters: an id with one is not an id any tool or row key could carry safely. */
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** One bone of a file, or undefined for something that cannot be one (no id, or an id with control characters). Bad values become defaults. */
function readBone(raw: unknown): Bone | undefined {
  const r = record(raw);
  if (!r || typeof r.id !== 'string' || r.id === '' || CONTROL_CHARS.test(r.id)) return undefined;
  const length = typeof r.length === 'number' && Number.isFinite(r.length) && r.length > 0 ? r.length : 0.1;
  return {
    id: r.id,
    name: typeof r.name === 'string' && r.name !== '' ? r.name : r.id,
    parentId: typeof r.parentId === 'string' ? r.parentId : null,
    position: isVec3(r.position) ? r.position : [0, 0, 0],
    rotation: isVec3(r.rotation) ? r.rotation : [0, 0, 0],
    length,
    ...(r.connected === true ? { connected: true as const } : {}),
    ...(r.deform === false ? { deform: false as const } : {}),
  };
}

function readPose(raw: unknown, ids: ReadonlySet<string>): Record<string, BonePose> {
  const out: Record<string, BonePose> = {};
  for (const [id, value] of Object.entries(record(raw) ?? {})) {
    const r = record(value);
    if (!r || !ids.has(id)) continue;
    const pose: BonePose = { ...(isVec3(r.position) ? { position: r.position } : {}), ...(isVec3(r.rotation) ? { rotation: r.rotation } : {}), ...(isVec3(r.scale) ? { scale: r.scale } : {}) };
    if (Object.keys(pose).length > 0) out[id] = pose;
  }
  return out;
}

/**
 * The armature of an object in a file: bones with the same id appear once (the first), bones with the same name get a
 * suffix, a parent that is not in the list is dropped (the bone becomes a root), bones are put in parents-first order
 * (a cycle is cut), a bone connected without a parent is not connected, poses of unknown bones are dropped.
 * Returns undefined for anything that is not an armature.
 */
export function readArmature(raw: unknown): Armature | undefined {
  const r = record(raw);
  if (!r || !Array.isArray(r.bones)) return undefined;
  const ids = new Set<string>();
  const names = new Set<string>();
  const bones: Bone[] = [];
  for (const item of r.bones.slice(0, MAX_BONES)) {
    const bone = readBone(item);
    if (!bone || ids.has(bone.id)) continue;
    ids.add(bone.id);
    let name = bone.name;
    for (let n = 1; names.has(name); n++) name = `${bone.name}.${String(n).padStart(3, '0')}`;
    names.add(name);
    bones.push(name === bone.name ? bone : { ...bone, name });
  }
  const linked = bones.map((b) => (b.parentId !== null && (!ids.has(b.parentId) || b.parentId === b.id) ? { ...b, parentId: null } : b));
  const ordered = parentsFirst(linked).map((b) => {
    if (!b.connected || b.parentId !== null) return b;
    const { connected: _connected, ...rest } = b;
    return rest;
  });
  const pose = readPose(r.pose, ids);
  // The root bone must be a bone without a parent bone.
  const root = typeof r.rootBone === 'string' ? ordered.find((b) => b.id === r.rootBone && b.parentId === null) : undefined;
  return { bones: ordered, ...(Object.keys(pose).length > 0 ? { pose } : {}), ...(root ? { rootBone: root.id } : {}) };
}

/** The `skin` of an object in a file. Whether the armature exists is checked afterwards (`repairRig`). */
export function readSkin(raw: unknown): SceneObject['skin'] {
  const r = record(raw);
  if (!r || typeof r.armatureId !== 'string' || r.armatureId === '') return undefined;
  return { armatureId: r.armatureId, ...(r.enabled === false ? { enabled: false } : {}) };
}
