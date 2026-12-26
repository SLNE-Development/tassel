import type { Preferences } from '../../core/preferences';

/** What the bake dialog starts with: the size and the samples of the settings. */
export const bakeStart = (preferences: Pick<Preferences, 'bakeSize' | 'bakeSamples'>): { size: number; samples: number } => ({
  size: preferences.bakeSize,
  samples: preferences.bakeSamples,
});
