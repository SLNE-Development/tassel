import { execute } from '../app/store';
import { getT } from '../i18n';
import { notifyError, notifyInfo } from './toast';

/** Says what of an opened file was dropped. Stays until closed: saving the document makes the loss permanent. */
function notifyDropped(warnings: string[] | undefined): void {
  const t = getT().files;
  if (warnings) notifyInfo(t.droppedTitle, [...warnings, t.droppedHint].join(' '), 0);
}

/** `document.load` for the UI: also shows what of the file was dropped. */
export async function loadDocument(params: { json: string; name?: string; filePath?: string; activate?: boolean }): Promise<void> {
  const { warnings } = (await execute('document.load', params)) as { warnings?: string[] };
  notifyDropped(warnings);
}

/** `asset.open` for the UI: shows a failure, and what of the asset's file was dropped. */
export async function openAsset(asset: string): Promise<void> {
  try {
    const { warnings } = (await execute('asset.open', { asset })) as { warnings?: string[] };
    notifyDropped(warnings);
  } catch (error) {
    notifyError(error);
  }
}
