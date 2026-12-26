// What the shortcuts can ask of the pixel editor that is on screen: zoom, fit, and the brush stroke in progress.
// The editor registers itself while it is mounted; without it the actions are not offered.

export interface PixelEditorControl {
  zoomBy(direction: 1 | -1): void;
  fit(): void;
  /** The pointer is over the editor: Space pans only there (the old handler did the same: it asked for the pointer over the editor). */
  hovered(): boolean;
  /** A brush stroke is in progress (the pointer is down and painting). */
  stroking(): boolean;
  /** Takes the stroke back, as if it had not been painted. */
  cancelStroke(): void;
}

let current: PixelEditorControl | null = null;

/** Registers the editor; returns the function that takes it off again (only if it is still the registered one). */
export function registerPixelEditor(control: PixelEditorControl): () => void {
  current = control;
  return () => {
    if (current === control) current = null;
  };
}

export const pixelEditorControl = (): PixelEditorControl | null => current;
