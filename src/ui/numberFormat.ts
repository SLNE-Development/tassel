import { useApp } from '../app/store';
import { useT } from '../i18n';
import type { Preferences } from '../core/preferences';
import { formatDecimals, fromDisplayLength, toDisplayLength, DEFAULT_DECIMALS, type LengthUnit } from '../core/units';
import { useIsMinecraft } from './format';

/** What a number field needs to show and read numbers the way the settings say. */
export interface NumberFormat {
  /** Shown as text: `value` is what the field holds (meters for a length). */
  format(value: number): string;
  /** What was typed (in the shown unit) as the value the field holds. */
  read(typed: number): number;
  /** Length fields only: the unit the numbers are shown in. */
  unit: LengthUnit;
  /** Value change per pixel of a scrub drag is multiplied by this. */
  scrubSpeed: number;
}

export interface NumberFormatInput {
  numberDecimals: number;
  lengthUnit: LengthUnit;
  scrubSpeed: number;
}

/**
 * The format of a field. `length`: the field holds meters of a free document and is shown in `lengthUnit`.
 * `plain`: a field of the interface itself (the settings window), which keeps the standard look.
 */
export function numberFormatOf(prefs: NumberFormatInput, locale: string, options: { length?: boolean; free?: boolean; plain?: boolean } = {}): NumberFormat {
  if (options.plain) return { format: (v) => formatDecimals(v, locale, DEFAULT_DECIMALS), read: (v) => v, unit: 'm', scrubSpeed: 1 };
  const unit: LengthUnit = options.length && options.free !== false ? prefs.lengthUnit : 'm';
  return {
    format: (v) => formatDecimals(toDisplayLength(v, unit), locale, prefs.numberDecimals),
    read: (v) => fromDisplayLength(v, unit),
    unit,
    scrubSpeed: prefs.scrubSpeed,
  };
}

/** The unit shown for lengths in the active document: the setting in a free document, meters in a Minecraft one. */
export const lengthUnitOf = (prefs: Pick<Preferences, 'lengthUnit'>, minecraft: boolean): LengthUnit => (minecraft ? 'm' : prefs.lengthUnit);

/** The format of a number field, following the settings and the active document. */
export function useNumberFormat(options: { length?: boolean; plain?: boolean } = {}): NumberFormat {
  const t = useT();
  const numberDecimals = useApp((s) => s.preferences.numberDecimals);
  const lengthUnit = useApp((s) => s.preferences.lengthUnit);
  const scrubSpeed = useApp((s) => s.preferences.scrubSpeed);
  const minecraft = useIsMinecraft();
  return numberFormatOf({ numberDecimals, lengthUnit, scrubSpeed }, t.locale, { ...options, free: !minecraft });
}

/** The unit symbol of lengths in the active document ("m", "cm" or "mm"). */
export function useLengthUnit(): LengthUnit {
  const lengthUnit = useApp((s) => s.preferences.lengthUnit);
  return lengthUnitOf({ lengthUnit }, useIsMinecraft());
}
