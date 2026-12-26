// How the editor shows and keys bones while an armature is worked on. A setting of the editor, not part of any document
// (and so not undoable, never saved).
import { create } from 'zustand';

export interface RigView {
  /** Draw the bones over the meshes they sit inside, so that they can be seen and clicked there. */
  inFront: boolean;
  /** Dragging a bone in pose mode keys the changed channel at the playhead, whether or not the bone has keys yet. */
  autoKey: boolean;
}

export const useRigView = create<RigView>(() => ({ inFront: true, autoKey: false }));

export const toggleBonesInFront = (): void => useRigView.setState((s) => ({ inFront: !s.inFront }));
export const toggleAutoKey = (): void => useRigView.setState((s) => ({ autoKey: !s.autoKey }));
