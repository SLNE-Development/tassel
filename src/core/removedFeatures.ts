// The one place that knows what this version of Tessel no longer reads from .tessel files (untrusted input).

/** Removed `documentFormat` values with their English display names. */
const removedFormats: Readonly<Record<string, string>> = {
  episode: 'Episode',
  series: 'Series Format',
  storyboard: 'Storyboard',
};

/** Throws a readable error for a parsed project file of a removed document type; anything else passes. */
export function assertNoRemovedFeatures(raw: unknown): void {
  if (typeof raw !== 'object' || raw === null) return;
  const format = (raw as { documentFormat?: unknown }).documentFormat;
  if (typeof format !== 'string' || !Object.hasOwn(removedFormats, format)) return;
  const name = removedFormats[format];
  const article = /^[AEIOU]/.test(name) ? 'an' : 'a';
  throw new Error(`This file is ${article} ${name} document. Tessel no longer supports this document type; the file was not changed. Tessel 0.3.0 can still open it.`);
}

/**
 * Warnings (English) about removed data in a parsed project file of a kept document type; loading drops that
 * data, so saving the document removes it from the file. Never throws, whatever shape the file has.
 */
export function removedDataWarnings(raw: unknown): string[] {
  const warnings: string[] = [];
  const shots = (raw as { animation?: { shots?: unknown } | null } | null)?.animation?.shots;
  if (Array.isArray(shots) && shots.length > 0) {
    warnings.push(`The camera shot list (${shots.length === 1 ? '1 shot' : `${shots.length} shots`}) was dropped: Tessel no longer supports shot lists. The camera keyframes made from it are kept.`);
  }
  return warnings;
}
