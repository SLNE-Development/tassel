import { execute } from '../app/store';
import { getT } from '../i18n';
import { notifyInfo } from './toast';

/** `document.load` for the UI: also shows what of the file was dropped. */
export async function loadDocument(params: { json: string; name?: string; filePath?: string; activate?: boolean }): Promise<void> {
  const { warnings } = (await execute('document.load', params)) as { warnings?: string[] };
  const t = getT().files;
  // Stays until closed: saving the document makes the loss permanent.
  if (warnings) notifyInfo(t.droppedTitle, [...warnings, t.droppedHint].join(' '), 0);
}
