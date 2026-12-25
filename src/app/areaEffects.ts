import { selectDocState, useApp } from './store';
import { usePlayback } from './playback';

/** Whether entering the Render work area switches the viewport to the animated camera: when the document has camera keys. */
export const entersCameraView = (workspace: string, previous: string, cameraKeys: number): boolean => workspace === 'render' && previous !== 'render' && cameraKeys > 0;

let started = false;

/**
 * What entering a work area does besides showing its layout. The renderer each area remembers is part of
 * `app.set_workspace` (core/workspace.ts); the camera view, a playback setting, is done here: the Render area
 * looks through the animated camera if there is one, and leaving it puts the setting back as it was, unless
 * the user changed it meanwhile. Returns the function that stops it. Call once at start-up.
 */
export function initAreaEffects(): () => void {
  if (started) return () => {};
  started = true;
  /** The camera view as it was before Render turned it on (null: Render did not touch it). */
  let before: boolean | null = null;
  const unsubscribe = useApp.subscribe((s, previous) => {
    if (s.workspace === previous.workspace) return;
    if (entersCameraView(s.workspace, previous.workspace, selectDocState(s).animation?.camera.length ?? 0)) {
      before = usePlayback.getState().cameraView;
      usePlayback.setState({ cameraView: true });
    } else if (previous.workspace === 'render' && before !== null) {
      // Still what Render set: the user did not change it, so it goes back.
      if (usePlayback.getState().cameraView) usePlayback.setState({ cameraView: before });
      before = null;
    }
  });
  return () => {
    unsubscribe();
    started = false;
    before = null;
  };
}
