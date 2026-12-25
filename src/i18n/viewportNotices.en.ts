// English messages of the 3D viewport (same keys as viewportNotices.de.ts).
import type { viewportNoticesDe } from './viewportNotices.de';

export const viewportNoticesEn: typeof viewportNoticesDe = {
  dragTargetGone: 'The dragged object no longer exists.',
  dragTargetsGone: 'One of the dragged objects no longer exists.',
  keyDragGone: 'The dragged keyframe no longer exists.',
  dragLeftEditMode: 'Edit Mode was left while dragging; nothing was changed.',
  dragMeshChanged: 'The mesh changed while dragging; nothing was changed.',
  deviceLost: (detail: string) => `The graphics device was lost (${detail}).`,
  unknownReason: 'unknown reason',
  initFailed: (detail: string) => `The 3D viewport could not be started: ${detail}`,
  restartHint: 'Restart Tessel.',
  rebuilding: 'The 3D viewport is being rebuilt.',
  givenUp: (times: number) => `The 3D viewport was rebuilt ${times} times and stays off now. Restart Tessel.`,
};
