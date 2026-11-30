// UI state of the World panel (WorldPanel.tsx) and the viewport tools it drives: placing road nodes,
// the terrain brush, drawing rivers, lakes and building blocks by clicking on the ground.
import { create } from 'zustand';
import { execute, selectDocState, useApp } from '../../app/store';
import type { RoadProfileId, SurfaceLayer } from '../../core/world/types';
import { setGroundClickHandler } from '../../viewport/groundClick';
import { notifyError } from '../toast';

const PANEL_KEY = 'tessel.world.open';

export type WorldTool = 'none' | 'road' | 'terrain' | 'river' | 'lake' | 'building';

export interface WorldUiState {
  panelOpen: boolean;
  tool: WorldTool;
  /** Road tool: profile of new edges, kind of new nodes, and the node new ones connect to. */
  profile: RoadProfileId;
  nodeKind: 'junction' | 'roundabout' | 'open';
  lastNode: string | null;
  /** Terrain brush. */
  brush: { mode: 'height' | 'flatten' | 'smooth' | 'layer'; radius: number; strength: number; layer: SurfaceLayer };
  /** Points clicked for a river, lake or building block that is being drawn. */
  draft: [number, number][];
  river: { width: number; depth: number; bank: 'boeschung' | 'kai' };
  building: { floors: number; roof: 'flat' | 'gable' | 'hip'; facadeStyle: 'altbau' | 'gruenderzeit' | 'nachkrieg' | 'plattenbau' | 'modern'; courtyard: boolean };
}

function stored(): boolean {
  try {
    return globalThis.localStorage?.getItem(PANEL_KEY) === '1';
  } catch {
    return false;
  }
}

export const useWorldUi = create<WorldUiState>(() => ({
  panelOpen: stored(),
  tool: 'none',
  profile: 'sammel',
  nodeKind: 'junction',
  lastNode: null,
  brush: { mode: 'height', radius: 15, strength: 1, layer: 'acker' },
  draft: [],
  river: { width: 20, depth: 3, bank: 'boeschung' },
  building: { floors: 5, roof: 'gable', facadeStyle: 'altbau', courtyard: true },
}));

export function setWorldPanelOpen(open: boolean): void {
  useWorldUi.setState({ panelOpen: open });
  if (!open) setWorldTool('none');
  try {
    globalThis.localStorage?.setItem(PANEL_KEY, open ? '1' : '0');
  } catch {
    // Remembering the panel state is a convenience only.
  }
}

export function toggleWorldPanel(): void {
  setWorldPanelOpen(!useWorldUi.getState().panelOpen);
}

const round = (v: number) => Math.round(v * 100) / 100;

/** What a click on the ground does with the active tool. */
async function groundClick(x: number, z: number, tolerance: number): Promise<void> {
  const ui = useWorldUi.getState();
  const p: [number, number] = [round(x), round(z)];
  if (ui.tool === 'road') {
    const nodes = selectDocState(useApp.getState()).world?.roads?.nodes ?? [];
    // Clicking near an existing node continues from it (or connects to it).
    const near = nodes.find((n) => Math.hypot(n.x - p[0], n.z - p[1]) < tolerance);
    if (near) {
      const edges = selectDocState(useApp.getState()).world?.roads?.edges ?? [];
      const linked = edges.some((e) => (e.from === ui.lastNode && e.to === near.id) || (e.to === ui.lastNode && e.from === near.id));
      if (ui.lastNode && ui.lastNode !== near.id && !linked) await execute('road.add_edge', { from: ui.lastNode, to: near.id, profile: ui.profile });
      useWorldUi.setState({ lastNode: near.id });
      return;
    }
    const result = (await execute('road.add_node', {
      x: p[0],
      z: p[1],
      kind: ui.nodeKind,
      profile: ui.profile,
      ...(ui.lastNode && nodes.some((n) => n.id === ui.lastNode) ? { connectTo: ui.lastNode } : {}),
    })) as { id: string };
    useWorldUi.setState({ lastNode: result.id });
  } else if (ui.tool === 'terrain') {
    await execute('terrain.paint', { mode: ui.brush.mode, center: p, radius: ui.brush.radius, strength: ui.brush.strength, ...(ui.brush.mode === 'layer' ? { layer: ui.brush.layer } : {}) });
  } else if (ui.tool === 'river' || ui.tool === 'lake' || ui.tool === 'building') {
    useWorldUi.setState({ draft: [...ui.draft, p] });
  }
}

export function setWorldTool(tool: WorldTool): void {
  useWorldUi.setState({ tool, draft: [], ...(tool === 'road' ? {} : { lastNode: null }) });
  setGroundClickHandler(tool === 'none' ? null : (x, z, _y, tolerance) => void groundClick(x, z, tolerance).catch(notifyError));
}

/** Creates the river, lake or building block from the drawn points. */
export async function finishDraft(): Promise<void> {
  const ui = useWorldUi.getState();
  try {
    if (ui.tool === 'river') await execute('water.add', { kind: 'river', path: ui.draft, ...ui.river });
    else if (ui.tool === 'lake') await execute('water.add', { kind: 'lake', polygon: ui.draft, depth: ui.river.depth, bank: ui.river.bank });
    else if (ui.tool === 'building') await execute('building.block', { polygon: ui.draft, ...ui.building });
    useWorldUi.setState({ draft: [] });
  } catch (error) {
    notifyError(error);
  }
}
