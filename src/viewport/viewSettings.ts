import type { Preferences } from '../core/preferences';
import type { ClipPlanes } from './docScene';
import type { GridLayout } from './grid';

// What the viewport preferences mean for the objects that draw: small and pure, so the tests can read them.

export function gridLayoutOf(preferences: Pick<Preferences, 'gridMode' | 'gridSize' | 'gridMajorEvery'>): GridLayout {
  return { mode: preferences.gridMode, size: preferences.gridSize, majorEvery: preferences.gridMajorEvery };
}

/** The user's own clip planes for the live view, or null while they are automatic. The far plane is always beyond the near one. */
export function clipPlanesOf(preferences: Pick<Preferences, 'clipMode' | 'clipNear' | 'clipFar'>): ClipPlanes | null {
  if (preferences.clipMode !== 'manual') return null;
  return { near: preferences.clipNear, far: Math.max(preferences.clipFar, preferences.clipNear * 2) };
}
