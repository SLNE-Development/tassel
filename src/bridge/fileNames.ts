// File names suggested to a native save dialog. The dialog looks the suggestion up before the user confirms, and
// on Windows looking up a network path already sends the user's NTLM hash to that server (#339): a name that comes
// from a document must therefore never be read as a path.
import { getT } from '../i18n';

/** Names Windows reserves for devices, also with an extension. */
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** The last part of `name` ("block/stone" -> "stone") as one path component: characters Windows forbids and control
 * characters are replaced, trailing dots and spaces are cut off; "untitled" if nothing is left (also of `..`). */
export function safeFileName(name: string): string {
  const last = name.split(/[\\/]/).pop()!;
  // eslint-disable-next-line no-control-regex
  const safe = last.replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/, '');
  return DEVICE.test(safe) ? `_${safe}` : safe || getT().documents.untitled;
}

export const suggestedFileName = (name: string, extension: string): string => `${safeFileName(name)}.${extension}`;
