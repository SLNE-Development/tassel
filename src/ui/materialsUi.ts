import { create } from 'zustand';
import { execute, selectDocState, useApp } from '../app/store';
import { materialsOf } from '../core/assets/model';
import { getT } from '../i18n';
import { activeFormat } from './format';
import { openPanel } from './layout/layoutStore';
import { getPanel, isShown } from './layout/registry';
import { runGuarded } from './shortcuts/guards';
import { notifyError } from './toast';

// What the materials panel (a swatch per material of the document) and the material tab share: which
// material the tab shows, the operations on materials, and dragging a material onto an object.

/** The panel that edits one material (its tab, in the right column by default). */
export const MATERIAL_PANEL = 'material';

/**
 * The material the material tab shows although the active object has another one (or none): the one picked
 * in the materials panel. It applies to the object that was active then; with another active object the
 * tab follows that object's material again.
 */
export const useMaterialFocus = create<{ materialId: string | null; forObject: string | null }>(() => ({ materialId: null, forObject: null }));

/** The id of the material the tab shows: the picked one if it still exists for the active object, else the object's own. */
export function shownMaterialId(state: ReturnType<typeof selectDocState>, focus: { materialId: string | null; forObject: string | null }): string | null {
  if (focus.materialId !== null && focus.forObject === state.activeId && state.materials[focus.materialId]) return focus.materialId;
  const own = state.activeId ? (state.objects[state.activeId]?.materialId ?? null) : null;
  return own && state.materials[own] ? own : null;
}

/**
 * Shows the material in the material tab and brings that tab to the front. Where the tab has nothing to show
 * (the paint workspace, a Minecraft document) the layout stays as it is: only the focus is set.
 */
export function showMaterial(materialId: string): void {
  const app = useApp.getState();
  useMaterialFocus.setState({ materialId, forObject: selectDocState(app).activeId });
  if (isShown(getPanel(MATERIAL_PANEL), { format: activeFormat(), workspace: app.workspace })) openPanel(MATERIAL_PANEL);
}

/**
 * Runs a command that gives objects a material. The first material assignment in a document
 * switches the viewport to material shading, so that the result is visible.
 */
export async function assigning(run: () => Promise<unknown>): Promise<void> {
  const state = selectDocState(useApp.getState());
  const first = !Object.values(state.objects).some((o) => materialsOf(state, o).size > 0);
  try {
    await run();
    if (first && useApp.getState().shading !== 'material') await execute('view.set_shading', { shading: 'material' });
  } catch (error) {
    notifyError(error);
  }
}

/** Gives the objects (default: the selection) the material. */
export const assignMaterial = (materialId: string, ids?: string[]): Promise<void> => assigning(() => execute('material.assign', ids ? { materialId, ids } : { materialId }));

/** A new material of the document, not assigned to anything; it is shown in the material tab. */
export async function createMaterial(): Promise<void> {
  try {
    const created = (await execute('material.create', { name: getT().materials.title })) as { id: string };
    showMaterial(created.id);
  } catch (error) {
    notifyError(error);
  }
}

/** A copy of the material, not assigned to anything; it is shown in the material tab. */
export async function duplicateMaterial(id: string): Promise<void> {
  try {
    const copy = (await execute('material.duplicate', { id })) as { id: string };
    showMaterial(copy.id);
  } catch (error) {
    notifyError(error);
  }
}

/** Deletes the material the way every way of starting the command does: a material in use asks first (`runGuarded`, the guard of `material.delete`). */
export function deleteMaterial(id: string): void {
  void runGuarded('material.delete', { id }).catch(notifyError);
}

// ---- dragging a material onto an object --------------------------------------------------------------

export const MATERIAL_MIME = 'application/x-tessel-material';

export const isMaterialDrag = (event: { dataTransfer: DataTransfer | null }): boolean => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes(MATERIAL_MIME);

/** The id of the material dropped, or null. */
export function droppedMaterial(event: { dataTransfer: DataTransfer | null }): string | null {
  const value = event.dataTransfer?.getData(MATERIAL_MIME) ?? '';
  return value === '' ? null : value;
}
