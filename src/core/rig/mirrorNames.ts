// The other side of a bone: `Arm.L` <-> `Arm.R`, `arm_l` <-> `arm_r`, `LeftArm` <-> `RightArm`. Used by the mirror modifier
// (through its bone hook) to give the mirrored half of a skinned mesh the bones of the other side. DOM-free.
import type { Armature } from '../types';

const PAIRS: Record<string, string> = { l: 'r', r: 'l', left: 'right', right: 'left' };

/** A side word: standing alone (after the start or a non-letter) or as a capitalised part of a camel-case name, and not part of a longer word. */
const SIDE = /(^|[^A-Za-z]|(?<=[a-z0-9]))(?:(left|right|Left|Right|LEFT|RIGHT)(?![a-z])|([lrLR])(?![A-Za-z]))/g;

/** The name with its side swapped, or null when it names no side. Case is kept: `L` -> `R`, `left` -> `right`, `Left` -> `Right`, `LEFT` -> `RIGHT`. */
export function counterpartName(name: string): string | null {
  const found: { start: number; end: number; swapped: string }[] = [];
  name.replace(SIDE, (match: string, before: string, long: string | undefined, short: string | undefined, offset: number) => {
    const word = (long ?? short)!;
    // After a letter (camel case) only a capitalised word counts: `armL`, `UpperArmL`, `ArmLeft`; not the end of `shelf`.
    if (before === '' && offset > 0 && !/^[A-Z]/.test(word)) return match;
    const other = PAIRS[word.toLowerCase()];
    const out = word === word.toUpperCase() ? other.toUpperCase() : word[0] === word[0].toUpperCase() ? other[0].toUpperCase() + other.slice(1) : other;
    found.push({ start: offset + before.length, end: offset + match.length, swapped: out });
    return match;
  });
  // A side at the end (`Left.L`: the `.L` counts), else one at the start, else the first.
  const pick = found.find((f) => f.end === name.length) ?? found.find((f) => f.start === 0) ?? found[0];
  return pick ? name.slice(0, pick.start) + pick.swapped + name.slice(pick.end) : null;
}

/** Bone id -> id of the bone on the other side, for the bones that have one (a bone with that name exists). */
export function mirrorBoneMap(armature: Armature): ReadonlyMap<string, string> {
  const byName = new Map<string, string>();
  for (const bone of armature.bones) if (!byName.has(bone.name)) byName.set(bone.name, bone.id);
  const out = new Map<string, string>();
  for (const bone of armature.bones) {
    const other = counterpartName(bone.name);
    const id = other === null ? undefined : byName.get(other);
    if (id !== undefined && id !== bone.id) out.set(bone.id, id);
  }
  return out;
}
