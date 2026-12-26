import { execute } from '../app/store';
import { requestCloseDoc, saveActiveDoc, type KeptTexture } from './actions';

/**
 * "Save and close" of a tab. Resolves the names of the linked textures whose skipped painting keeps the document
 * unsaved: the tab then stays open, because closing it would lose the painting to the library file on the next open
 * and the generic "unsaved changes" question would only lead into the same save again. Otherwise the tab is closed
 * once it is saved (it asks again if something changed while the file was written).
 */
export async function saveAndCloseDoc(id: string): Promise<KeptTexture[]> {
  let kept: KeptTexture[] = [];
  // Saving works on the active document, so bring this one to the front first.
  await execute('document.switch', { id });
  const saved = await saveActiveDoc(false, undefined, undefined, (textures) => (kept = textures));
  if (kept.length > 0) return kept;
  if (saved) await requestCloseDoc(id, true);
  return [];
}

/**
 * The kept textures "Write to the library file" may write. Not those whose library source is unavailable: that would put
 * the image into the project instead; they need the source reconnected and a new save.
 */
export const writableKept = (textures: readonly KeptTexture[]): KeptTexture[] => textures.filter((texture) => texture.code !== 'sourceUnavailable');

/** "Write to the library file" for the textures `saveAndCloseDoc` named (the writable ones), then saves and closes again. */
export async function writeKeptAndClose(id: string, textures: readonly KeptTexture[]): Promise<KeptTexture[]> {
  await execute('document.switch', { id });
  // By id: names may repeat and may change while the question is open.
  for (const { textureId } of writableKept(textures)) await execute('library.save_texture', { id: textureId });
  return saveAndCloseDoc(id);
}
