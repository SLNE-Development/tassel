// The other side of a bone: `Arm.L` <-> `Arm.R`, `arm_l` <-> `arm_r`, `LeftArm` <-> `RightArm`. Used by the mirror modifier
// (through its bone hook) to give the mirrored half of a skinned mesh the bones of the other side. DOM-free.
import type { Armature } from '../types';

const PAIRS: Record<string, string> = { l: 'r', r: 'l', left: 'right', right: 'left' };

/** A side word: standing alone (after the start or a non-letter) or as a capitalised part of a camel-case name, and not part of a longer word. */
const SIDE = /(^|[^A-Za-z]|(?<=[a-z0-9]))(?:(left|right|Left|Right|LEFT|RIGHT)(?![a-z])|([lrLR])(?![A-Za-z]))/g;

/** The name with its side swapped, or null when it names no side. Case is kept: `L` -> `R`, `left` -> `right`, `Left` -> `Right`, `LEFT` -> `RIGHT`. */
export function counterpartName(name: string): string | null {
  let swapped: string | null = null;
  name.replace(SIDE, (match: string, before: string, long: string | undefined, short: string | undefined, offset: number) => {
    if (swapped !== null) return match;
    const word = (long ?? short)!;
    // After a letter (camel case) only a capitalised word counts: `armL`, `UpperArmL`, `ArmLeft`; not the end of `shelf`.
    if (before === '' && offset > 0 && !/^[A-Z]/.test(word)) return match;
    const other = PAIRS[word.toLowerCase()];
    const out = word === word.toUpperCase() ? other.toUpperCase() : word[0] === word[0].toUpperCase() ? other[0].toUpperCase() + other.slice(1) : other;
    swapped = name.slice(0, offset + before.length) + out + name.slice(offset + match.length);
    return match;
  });
  return swapped;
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
