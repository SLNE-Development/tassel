import { create } from 'zustand';
import { selectDocState, useApp } from '../../app/store';
import type { DocState, SceneObject } from '../../core/types';
import { uvBackgrounds, type UvBackground } from '../../core/workDefaults';
import { followPreferences } from '../followPreferences';

export { uvBackgrounds, type UvBackground };

/** Transient state of the UV workspace. */
export interface UvUiState {
  /** Share of the centre the UV editor takes; the 3D viewport gets the rest. */
  split: number;
  background: UvBackground;
  /** Where the unwrap menu opened by its shortcut is shown (client coordinates), or null. */
  unwrapMenuAt: { x: number; y: number } | null;
  clearConfirmOpen: boolean;
  /** Counts requests to frame the 0..1 square. */
  fitRequests: number;
  /** The last request to zoom the view one step about its centre (keyboard) and how many came so far. */
  zoomRequests: { count: number; direction: 1 | -1 };
  /** Objects that lost their UVs to a mesh operation and have not been unwrapped again. */
  dropped: Readonly<Record<string, true>>;
}

export const useUvUi = create<UvUiState>(() => ({
  split: 0.5,
  background: 'texture',
  unwrapMenuAt: null,
  clearConfirmOpen: false,
  fitRequests: 0,
  zoomRequests: { count: 0, direction: 1 },
  dropped: {},
}));

// The split and the background start from the settings (and follow them when they change).
followPreferences(useUvUi, { split: (p) => p.uvSplit, background: (p) => p.uvBackground });

let mountedViews = 0;

/** The UV view (not the cuboid UV editor of Minecraft documents) is on screen: the zoom actions are offered. Returns the unmount. */
export function mountUvView(): () => void {
  mountedViews++;
  let done = false;
  return () => {
    if (!done) mountedViews--;
    done = true;
  };
}

export const uvViewMounted = (): boolean => mountedViews > 0;

/** The object whose UVs the editor shows: the one being edited, else the active one. */
export function uvObject(state: DocState): SceneObject | undefined {
  const id = state.edit?.objectId ?? state.activeId;
  return id ? state.objects[id] : undefined;
}

// Mesh operations keep the UVs, but a mesh replaced from data (scene.upsert_mesh, group.sync) may come without
// them. Clearing them (or undoing an unwrap) keeps the very same faces array, so the two can be told apart.
useApp.subscribe((app, previous) => {
  const [now, before] = [selectDocState(app), selectDocState(previous)];
  if (now.objects === before.objects || app.activeDocId !== previous.activeDocId) return;
  let dropped = useUvUi.getState().dropped;
  const set = (id: string, lost: boolean) => {
    if (lost === (id in dropped)) return;
    const { [id]: _, ...rest } = dropped;
    dropped = lost ? { ...dropped, [id]: true } : rest;
  };
  for (const id of Object.keys(dropped)) if (!now.objects[id]) set(id, false);
  for (const [id, object] of Object.entries(now.objects)) {
    const old = before.objects[id];
    if (!old || old.mesh === object.mesh) continue;
    if (object.mesh.uvs) set(id, false);
    else if (old.mesh.uvs) set(id, old.mesh.faces !== object.mesh.faces);
  }
  if (dropped !== useUvUi.getState().dropped) useUvUi.setState({ dropped });
});

// The unwrap menu opens at the pointer, like the menus of other modelling tools.
export const pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
window.addEventListener('pointermove', (event) => {
  pointer.x = event.clientX;
  pointer.y = event.clientY;
});
