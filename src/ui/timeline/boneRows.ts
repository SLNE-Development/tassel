// Timeline rows of bones. A row id is a string, as for objects and the camera; a bone row carries the armature and the bone.
import { boneTracksOf } from '../../core/animation';
import { own } from '../../core/state';
import type { DocState, ObjectTrack } from '../../core/types';

const PREFIX = '\u0000bone\u0001';
const SEP = '\u0001';

/** The id of the row of one bone (ids of objects and bones never hold control characters). */
export const boneRowId = (armatureId: string, boneId: string): string => `${PREFIX}${armatureId}${SEP}${boneId}`;

/** The armature and bone of a bone row, or null for any other row. */
export function parseBoneRow(row: string): { armatureId: string; boneId: string } | null {
  if (!row.startsWith(PREFIX)) return null;
  const [armatureId, boneId] = row.slice(PREFIX.length).split(SEP);
  return armatureId && boneId ? { armatureId, boneId } : null;
}

/** The bone rows the timeline shows: the selected bones of the armature in pose mode or bone editing. */
export function shownBoneRows(state: Pick<DocState, 'rig'>): string[] {
  const rig = state.rig;
  return rig ? rig.bones.map((bone) => boneRowId(rig.objectId, bone)) : [];
}

/** The track of the bone of a row in the active clip, or undefined. */
export function boneTrackOf(state: Pick<DocState, 'animation'>, row: string): ObjectTrack | undefined {
  const parsed = parseBoneRow(row);
  const tracks = parsed ? boneTracksOf(state.animation, parsed.armatureId) : undefined;
  return parsed && tracks ? own(tracks, parsed.boneId) : undefined;
}
