// UI state of the asset, instance and scatter tools (ui/scene): the viewport tool that is active, its
// settings, the open dialogs, and the viewport engine the tools draw into.
import { create } from 'zustand';
import { execute, selectDocState, useApp } from '../../app/store';
import { openPath } from '../../bridge/dialogPaths';
import type { Vec3 } from '../../core/types';
import { getT } from '../../i18n';
import { notifyError, notifyInfo } from '../toast';

/** What the viewport tools need from the viewport engine (src/viewport/engine.ts). */
export interface ViewportTools {
  groundPoint(clientX: number, clientY: number, onObjects?: boolean): Vec3 | null;
  setAreaDraft(points: readonly (readonly [number, number])[]): void;
  setPreviewPoints(points: readonly (readonly [number, number])[]): void;
}

let engine: ViewportTools | null = null;

/** Called by the viewport when its engine is created (and with null when it goes). */
export function setViewportTools(tools: ViewportTools | null): void {
  engine = tools;
}

export function viewportTools(): ViewportTools | null {
  return engine;
}

export type SceneTool = 'brush' | 'erase' | 'lasso' | 'area';

export interface SceneUiState {
  tool: SceneTool | null;
  /** Brush and eraser radius in meters. */
  brushRadius: number;
  /** Least distance between painted instances in meters. */
  brushSpacing: number;
  brushScale: [number, number];
  areaName: string;
  areaKind: string;
  scatterOpen: boolean;
  /** The asset whose (selected) instances the replace dialog is about. */
  replaceFrom: string | null;
  /** Outliner filter text (`kind=baum`, or a word). */
  outlinerFilter: string;
  /** Instance sets whose instances are listed in the outliner. */
  expandedSets: Readonly<Record<string, boolean>>;
  /** The asset picked in the asset browser. */
  browserAsset: string | null;
  browserOpen: boolean;
}

export const useSceneUi = create<SceneUiState>(() => ({
  tool: null,
  brushRadius: 3,
  brushSpacing: 2,
  brushScale: [0.8, 1.2],
  areaName: '',
  areaKind: 'wald',
  scatterOpen: false,
  replaceFrom: null,
  outlinerFilter: '',
  expandedSets: {},
  browserAsset: null,
  // A tab of the default layout (the layout decides once it is stored).
  browserOpen: true,
}));

/** The active object if it is an instance set. */
export function activeInstanceSet(): string | null {
  const state = selectDocState(useApp.getState());
  const id = state.activeId;
  return id && state.objects[id]?.instances ? id : null;
}

/** The marker of a tool's own panel (its fields are inside): Escape leaves the tool also while one of them has the focus. */
export const SCENE_TOOL_PANEL = '[data-scene-tool-panel]';

/** Switches a viewport tool on (or off when it is on already). Brush, eraser and lasso need an instance set. */
export function toggleTool(tool: SceneTool): void {
  const current = useSceneUi.getState().tool;
  if (current === tool) return setTool(null);
  if (tool !== 'area' && !activeInstanceSet()) {
    notifyInfo(getT().prefabs.needSet, getT().prefabs.needSetHint);
    return;
  }
  setTool(tool);
}

export function setTool(tool: SceneTool | null): void {
  useSceneUi.setState({ tool });
  if (tool !== 'area') viewportTools()?.setAreaDraft([]);
}

/** Opens the scatter dialog. */
export function openScatter(): void {
  useSceneUi.setState({ scatterOpen: true });
}

/** Opens a .tessel file as a new asset (desktop app). */
export async function defineAssetFromFile(): Promise<void> {
  const { isTauri } = await import('@tauri-apps/api/core');
  if (!isTauri()) throw new Error(getT().files.desktopOnly);
  const { open } = await import('@tauri-apps/plugin-dialog');
  const path = await open({ multiple: false, directory: false, defaultPath: openPath('projectsFolder'), filters: [{ name: getT().files.project, extensions: ['tessel'] }] });
  if (!path) return;
  // Choosing a linked file again reads it again: that is how a refused network link is relinked.
  const linked = Object.values(selectDocState(useApp.getState()).assets ?? {}).find((a) => a.path && sameFile(a.path, path));
  const asset = (await (linked ? execute('asset.reload', { asset: linked.id }) : execute('asset.define', { path }))) as { id: string };
  useSceneUi.setState({ browserAsset: asset.id, browserOpen: true });
}

/** Whether two paths name the same file. Windows paths (drive letter or network path) are compared without regard
 * to separator style and ASCII case. */
function sameFile(a: string, b: string): boolean {
  const key = (path: string) => (/^([a-z]:|[\\/]{2})/i.test(path) ? path.replace(/\//g, '\\').replace(/[A-Z]/g, (c) => c.toLowerCase()) : path);
  return key(a) === key(b);
}

/** Makes the selected objects an asset, replaced by one instance of it. */
export async function defineAssetFromSelection(): Promise<void> {
  const state = selectDocState(useApp.getState());
  if (state.selection.length === 0) {
    notifyInfo(getT().toasts.noActiveObject, getT().toasts.noActiveObjectHint);
    return;
  }
  try {
    const asset = (await execute('asset.define', { fromIds: state.selection, replace: true })) as { id: string };
    useSceneUi.setState({ browserAsset: asset.id, browserOpen: true });
  } catch (error) {
    notifyError(error);
  }
}

/** MIME type of an asset dragged from the asset browser (the asset id as data). */
export const ASSET_DRAG_TYPE = 'application/x-tessel-asset';
