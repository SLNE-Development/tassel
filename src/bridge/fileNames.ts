// File names suggested to a native save dialog. The dialog looks the suggestion up before the user confirms, and
// on Windows looking up a network path already sends the user's NTLM hash to that server (#339): a name that comes
// from a document must therefore never be read as a path.
import { getT } from '../i18n';

/** `name` as one path component: separators, drive prefixes, control characters and other characters Windows
 * forbids are replaced; a name of dots and spaces only (`..`) becomes "untitled". */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  return /^[. ]*$/.test(safe) ? getT().documents.untitled : safe;
}

export const suggestedFileName = (name: string, extension: string): string => `${safeFileName(name)}.${extension}`;
