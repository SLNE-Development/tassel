// All findings of the animation check (anim.check, the timeline's warning marks, the check list in the
// animation panel): the key and write-log checks of animWrites.ts plus the shot list check. DOM-free.
import { checkAnimation, type AnimIssue } from './animWrites';
import { shotsInSync } from './cameraShots';
import type { DocState } from './types';

/** Issues of the animation for the objects `ids` (default all; camera findings always). */
export function animationIssues(state: DocState, ids?: readonly string[]): AnimIssue[] {
  const issues = checkAnimation(state, ids);
  const shots = state.animation?.shots;
  if (shots && shots.length > 0 && !shotsInSync(state.animation)) {
    issues.push({
      kind: 'shots_out_of_sync',
      id: '',
      name: 'camera',
      channel: 'camera',
      from: shots[0].from,
      to: shots[shots.length - 1].to - 1,
      message:
        'The camera keys inside the shot list were changed since camera.shots_set made them, so they no longer match the shots. Run camera.shots_set again to rebuild them (or ignore this if the change was intended).',
    });
  }
  return issues;
}
