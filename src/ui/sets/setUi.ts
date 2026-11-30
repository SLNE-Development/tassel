import { create } from 'zustand';
import { execute, selectDocState, useApp } from '../../app/store';
import { pickGeoJsonFile, pickSetFile } from '../../bridge/sets';
import { getT, type Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { notifyInfo, notifySuccess } from '../toast';
import { particleKinds } from '../../core/sets/types';
import { FREE_ONLY, SET_ONLY } from '../../core/formats';

// UI state and actions of sets, maps, zoom chains and particles (src/ui/sets).

const BROWSER_KEY = 'tessel.sets.browser';

function storedOpen(): boolean {
  try {
    return localStorage.getItem(BROWSER_KEY) === '1';
  } catch {
    return false;
  }
}

export const useSetUi = create<{ browserOpen: boolean }>(() => ({ browserOpen: storedOpen() }));

export function setBrowserOpen(open: boolean): void {
  useSetUi.setState({ browserOpen: open });
  try {
    localStorage.setItem(BROWSER_KEY, open ? '1' : '0');
  } catch {
    // Not remembered; the panel still opens.
  }
}

/** Asks for a set file and includes it in the active document. */
export async function insertSetFromFile(): Promise<void> {
  const path = await pickSetFile();
  if (!path) return;
  await execute('set.insert', { path });
}

/** Opens the set of the active inclusion in its own tab. */
export async function openActiveSet(): Promise<unknown> {
  const state = selectDocState(useApp.getState());
  const id = state.activeId;
  if (!id || !state.objects[id]?.setRef) return notifyInfo(getT().sets.openSet, getT().toasts.noActiveObject);
  return execute('set.open', { id });
}

/** Asks for a GeoJSON file and imports it into the active map set. */
export async function importGeoJsonFile(): Promise<void> {
  const path = await pickGeoJsonFile();
  if (!path) return;
  const result = (await execute('map.import_geojson', { path })) as { regions: string[]; warnings: string[] };
  notifySuccess(getT().sets.imported(result.regions.length), result.warnings.slice(0, 3).join(' ') || undefined);
}

export async function reloadSets(): Promise<void> {
  const result = (await execute('set.reload', {})) as { changed: string[] };
  notifySuccess(getT().sets.reloaded(result.changed.length));
}

type Text = (t: Dictionary) => string;
type Define = (action: Omit<Action, 'title' | 'group'> & { title: Text; group: 'file' | 'add' | 'view' }) => Action;

/** The set, map and particle actions: the Set menu, the Add menu and the command palette. */
export const setActions = (action: Define): Action[] => [
  action({ id: 'set.new', title: (t) => t.sets.newSet, group: 'file', command: 'set.new', run: () => execute('set.new', { name: getT().sets.newSet, preset: 'empty' }) }),
  action({ id: 'set.new_map', title: (t) => t.sets.newMap, group: 'file', command: 'set.new', run: () => execute('set.new', { name: getT().sets.map, preset: 'map' }) }),
  action({ id: 'set.new_earth', title: (t) => t.sets.newEarth, group: 'file', command: 'set.new', run: () => execute('set.new', { name: 'Erde', preset: 'earth' }) }),
  action({ id: 'set.insert_file', title: (t) => t.sets.insert, group: 'add', command: 'set.insert', run: insertSetFromFile }),
  action({ id: 'set.open_active', title: (t) => t.sets.openSet, group: 'file', command: 'set.open', formats: FREE_ONLY, run: openActiveSet }),
  action({ id: 'set.reload_all', title: (t) => t.sets.reload, group: 'file', command: 'set.reload', run: reloadSets }),
  action({ id: 'set.browser', title: (t) => t.sets.browserToggle, group: 'view', run: () => setBrowserOpen(!useSetUi.getState().browserOpen) }),
  action({ id: 'map.import_file', title: (t) => t.sets.importGeojson, group: 'file', command: 'map.import_geojson', formats: SET_ONLY, run: importGeoJsonFile }),
  ...particleKinds.map((kind) =>
    action({
      id: `particles.add_${kind}`,
      title: (t) => t.sets.addParticles(t.sets.kinds[kind]),
      group: 'add',
      command: 'particles.add',
      run: () => execute('particles.add', { kind, name: getT().sets.kinds[kind] }),
    }),
  ),
];
