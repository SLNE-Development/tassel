// The unit lengths are shown and typed in. Documents always hold meters; only the number fields of the UI
// convert (display and input, in the same place), so a value never changes by being shown in centimetres.

export const lengthUnits = ['m', 'cm', 'mm'] as const;
export type LengthUnit = (typeof lengthUnits)[number];

/** How many of the unit make one meter. */
export const unitsPerMeter: Readonly<Record<LengthUnit, number>> = { m: 1, cm: 100, mm: 1000 };

/** Meters as shown in `unit`. */
export const toDisplayLength = (meters: number, unit: LengthUnit): number => meters * unitsPerMeter[unit];

/**
 * A number typed in `unit` as meters. Meters stay exactly as typed; for the others the division's float noise
 * (12.3 cm = 0.12300000000000001 m) is cut off at twelve significant digits.
 */
export function fromDisplayLength(value: number, unit: LengthUnit): number {
  const factor = unitsPerMeter[unit];
  return factor === 1 ? value : Number((value / factor).toPrecision(12));
}

/** The decimals numbers are shown with by default (three, as before there was a setting). */
export const DEFAULT_DECIMALS = 3;

/**
 * A number as text with at most `decimals` decimals (six for a value that would show as 0 otherwise, so that a
 * merge distance of 0.0001 stays readable). Display only: nothing is rounded in the value itself.
 */
export function formatDecimals(value: number, locale: string, decimals: number = DEFAULT_DECIMALS): string {
  const digits = value !== 0 && Math.abs(value) < 10 ** -decimals ? Math.max(decimals, 6) : decimals;
  const scale = 10 ** digits;
  // Avoid "-0" and float noise like 0.30000000000000004.
  return (Math.round(value * scale) / scale + 0).toLocaleString(locale, { maximumFractionDigits: 6, useGrouping: false });
}

/** Cuts float noise off a value that was computed (scrubbing, arrow keys): six decimals, far below anything shown. */
export const tidy = (value: number): number => Math.round(value * 1e6) / 1e6 + 0;
