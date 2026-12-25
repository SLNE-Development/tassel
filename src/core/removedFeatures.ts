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
