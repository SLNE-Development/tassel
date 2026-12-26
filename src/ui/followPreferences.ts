import { useApp } from '../app/store';
import type { Preferences } from '../core/preferences';

// The state of a tool (brush, grid, split) starts from a default that is a setting, and follows it when the setting
// changes. Changing the tool itself changes nothing in the settings: it is the working state, the setting its start.

type Readers<S> = { readonly [K in keyof S]?: (preferences: Preferences) => S[K] };

/** `store` takes the value of each field from the preferences now, and again whenever that preference changes. Returns the unsubscribe. */
export function followPreferences<S>(store: { setState(changes: Partial<S>): void }, readers: Readers<S>): () => void {
  const entries = Object.entries(readers) as [keyof S, (preferences: Preferences) => S[keyof S]][];
  const apply = (preferences: Preferences, previous?: Preferences) => {
    const changes: Partial<S> = {};
    let any = false;
    for (const [field, read] of entries) {
      const value = read(preferences);
      if (previous && read(previous) === value) continue;
      changes[field] = value;
      any = true;
    }
    if (any) store.setState(changes);
  };
  apply(useApp.getState().preferences);
  return useApp.subscribe((app, previous) => {
    if (app.preferences !== previous.preferences) apply(app.preferences, previous.preferences);
  });
}
