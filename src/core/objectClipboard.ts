// The object clipboard (Ctrl+C / Ctrl+V): a snapshot of the copied objects with what they use, taken when
// they are copied. It does not depend on the objects or their document afterwards. Kept in core so that
// `scene.paste_from` can add it; not part of any document and not saved. DOM-free.
import type { ImportedScene } from './types';

let content: ImportedScene | null = null;

export function setObjectClipboard(scene: ImportedScene | null): void {
  content = scene;
}

export function objectClipboard(): ImportedScene | null {
  return content;
}
