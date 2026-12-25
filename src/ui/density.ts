import { effectiveRowHeight } from '../core/appearance';
import type { Preferences } from '../core/preferences';

// Pixel sizes that follow the density, for code that cannot read classes (canvases, row arithmetic).

/** Height of a timeline row: a little denser than the rows of the panels (22 px at normal density). */
export const trackRowHeight = (preferences: Preferences): number => Math.round(effectiveRowHeight(preferences)) - 6;
