import type { MetaValue } from '../core/types';

/** A typed value from what was typed: numbers and true/false become numbers and booleans. */
export function parseMetaValue(text: string): MetaValue {
  const trimmed = text.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  // Only text that is exactly how the number is written: "01067", "1e3" and "0x10" stay text.
  if (trimmed !== '' && Number.isFinite(Number(trimmed)) && String(Number(trimmed)) === trimmed) return Number(trimmed);
  return text;
}

/** What leaving a metadata field should save: nothing if the text is still the displayed value. */
export function metaChange(text: string, current: MetaValue): { value: MetaValue } | undefined {
  if (text === String(current)) return undefined;
  const value = parseMetaValue(text);
  return value === current ? undefined : { value };
}
