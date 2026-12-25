import { selectDocState, useApp } from './store';
import { usePlayback } from './playback';

/** Whether entering the Render work area switches the viewport to the animated camera: when the document has camera keys. */
export const entersCameraView = (workspace: string, previous: string, cameraKeys: number): boolean => workspace === 'render' && previous !== 'render' && cameraKeys > 0;

let started = false;

/**
 * What entering a work area does besides showing its layout. The renderer each area remembers is part of
 * `app.set_workspace` (core/workspace.ts); the camera view, a playback setting, is done here: the Render area
 * looks through the animated camera if there is one. Call once at start-up.
 */
export function initAreaEffects(): void {
  if (started) return;
  started = true;
  useApp.subscribe((s, previous) => {
    if (s.workspace === previous.workspace) return;
    if (entersCameraView(s.workspace, previous.workspace, selectDocState(s).animation?.camera.length ?? 0)) usePlayback.setState({ cameraView: true });
  });
}
