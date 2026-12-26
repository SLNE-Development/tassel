import { execute, selectDocState, useApp } from '../app/store';
import { exportFile, importFile, openProject, saveProject } from '../bridge/files';
import { openModelDialog } from './modelImport/modelImportFlows';
import { openBakeDialog } from './bake/bakeStore';
import { openRenderDialog } from './render/renderStore';
import { commandsById } from '../core/commands';
import { commandAllowedIn, FREE_ONLY, MINECRAFT_ONLY } from '../core/formats';
import { primitiveTypes } from '../core/mesh/primitives';
import type { SkipCode } from '../core/textureLibrary';
import { elementModes, shadings, tools, viewPresets, workspaces, type DocFormat, type ExportFormat, type ViewPreset } from '../core/types';
import { getT, type Dictionary } from '../i18n';
import { groupSelection, newEmptyGroup, ungroupSelection } from './groupActions';
import { activeFormat } from './format';
import { deleteObjects } from './deleteObjects';
import { runOp } from './live';
import { newPrimitiveParams, withOpDefaults } from './opDefaults';
import { cancelKnife, confirmKnife, removeLastKnifePoint, startKnife } from './knifeTool';
import { cancelSlide, confirmSlide, slideActive, startSlide } from './slideTool';
import { minecraftActions } from './minecraft/minecraftActions';
import { modelImportActions } from './modelImport/modelImportActions';
import { paintActions } from './paint/paintActions';
import { previewActions } from './preview/previewActions';
import { clipActions } from './timeline/clipActions';
import { timelineActions } from './timeline/timelineActions';
import { notifyError, notifyInfo, notifySuccess } from './toast';
import { openSettings, useUi } from './uiStore';
import { uvActions } from './uv/uvActions';
import { toggleLibraryPanel } from './library/libraryUi';
import { notifyNotWritten, notifySavedResult } from './library/libraryNotices';
import { toggleHistoryPanel } from './history/historyUi';
import { resetLayout, useLayout } from './layout/layoutStore';
import { pixelActionDefs } from './pixel/pixelActions';
import { activeProject, pull, push, setPanelOpen, targetDir, togglePanel, useProjects } from './projects/projectsStore';
import { defaultKeys, effectiveKeys, splitCombo, useKeymap, type KeymapOverrides, normalizeCombo } from './keymap';
import { bindingScore, contexts, contextsOf } from './shortcuts/contexts';
import { holdActions } from './shortcuts/holdActions';
import type { HoldModifier } from './shortcuts/holds';
import { shellActions } from './shellActions';
import { agentToolActions } from './agentTools/install';
import { studioActions } from './studio/studioActions';
import { sceneActions } from './scene/register';
import { parentActions } from './scene/parentActions';
import { rigActions } from './rig/rigActions';
import { exitRig, inRig, toggleRig } from './rig/rigCommands';
import { activeArmature } from './rig/rigLogic';
import { own } from '../core/state';

/**
 * A UI action: something the user can trigger from a menu, a shortcut or the command palette.
 * This list is the single source for shortcuts; menus and tooltips derive their labels from it.
 */
export interface Action {
  id: string;
  /** In the current UI language; read it while rendering, never store it. */
  title: string;
  /** Palette group, e.g. "Datei" / "File". */
  group: string;
  /** Shortcuts like "Ctrl+Shift+Z", "Delete" or "Numpad1". The first one is shown in the UI. */
  keys?: readonly string[];
  /** Shortcuts that replace `keys` while in edit mode. */
  editKeys?: readonly string[];
  /** Mode the action belongs to. Its shortcuts only fire there, and the palette only lists it there. */
  when?: 'object' | 'edit';
  /** Also fires while a text field has focus. */
  inInputs?: boolean;
  /**
   * CSS selector of a widget of the action's own: Escape still runs the action while a field INSIDE that widget has
   * the focus (the settings of a tool leave the tool with Escape too).
   */
  fieldsWithin?: string;
  /** Its Escape key works with any modifier held too (Shift+Escape cancels a stroke as well); other keys are exact. */
  escapeWithModifiers?: boolean;
  /**
   * A hold action: it acts for as long as its key is down (`start` on the key down, `stop` on the key up, the window
   * losing the focus or a dialog opening) and never runs as a one-shot. Its keys are matched on the physical key and
   * may be a lone modifier or a plain key. See shortcuts/holds.ts.
   */
  hold?: { start(): void; stop(): void };
  /** Registry command this action stands for, so the palette does not list it twice. */
  command?: string;
  /** The action does what `command` does without parameters: the command gets no entry of its own. */
  covers?: boolean;
  /** Listed, but no shortcut runs it (an imported own command that was not confirmed yet). */
  disabled?: boolean;
  /** Not listed in the command palette. */
  hidden?: boolean;
  /**
   * Document formats the action is offered in; absent = what its registry `command` allows, else every
   * format. Menus, the tool rail, the palette and shortcuts leave out actions that do not fit the active
   * document (see `actionAllowedIn`).
   */
  formats?: readonly DocFormat[];
  /** Further condition for offering the action (palette, shortcuts), e.g. the workspace it belongs to. */
  available?(): boolean;
  run(): unknown;
}

type Text = (t: Dictionary) => string;

/** Defines an action whose title and palette group follow the UI language: both are looked up on every read. */
const action = ({ title, group, ...rest }: Omit<Action, 'title' | 'group'> & { title: Text; group: keyof Dictionary['groups'] }): Action => ({
  ...rest,
  get title() {
    return title(getT());
  },
  get group() {
    return getT().groups[group];
  },
});

export const inEditMode = () => selectDocState(useApp.getState()).edit !== null;

/**
 * Actions that are only offered in free documents, by id prefix; for the action families that are built
 * from other modules (UV, painting, the timeline) and do not all stand for a registry command.
 */
const freeOnlyPrefixes = ['uv.', 'paint.', 'timeline.', 'bake.'];

/** Whether the action works in a document of this format: its own `formats`, and what its registry command allows. */
export function actionAllowedIn(action: Pick<Action, 'id' | 'formats' | 'command'>, format: DocFormat): boolean {
  const declared = action.formats ?? (freeOnlyPrefixes.some((prefix) => action.id.startsWith(prefix)) ? FREE_ONLY : undefined);
  if (declared && !declared.includes(format)) return false;
  const def = action.command ? commandsById.get(action.command) : undefined;
  return !def || commandAllowedIn(def.id, def.formats, format);
}

/** Whether the action fits the active document's format. */
export const isAllowedHere = (action: Action) => actionAllowedIn(action, activeFormat());

/** Whether the action is offered in the current mode and document. */
export const isAvailable = (action: Action) =>
  isAllowedHere(action) && (!action.when || action.when === (inEditMode() ? 'edit' : 'object')) && (action.available?.() ?? true);

function toggleEditMode() {
  const state = selectDocState(useApp.getState());
  if (!state.edit && !state.activeId) return notifyInfo(getT().toasts.noActiveObject, getT().toasts.noActiveObjectHint);
  // On an armature the switch is bone editing; an empty has no mesh to edit.
  if (!state.edit && (state.rig || activeArmature(state))) return useApp.getState().workspace === 'paint' && !state.rig ? notifyInfo(getT().rig.toasts.paintNoBones, getT().rig.toasts.paintNoBonesHint) : toggleRig('edit');
  if (!state.edit && state.activeId && own(state.objects, state.activeId)?.empty) return notifyInfo(getT().rig.toasts.emptyNoEdit, getT().rig.toasts.emptyNoEditHint);
  return execute('edit.toggle');
}

/** A mesh operation: runs with its defaults and then offers its parameters in the "Letzte Aktion" panel. */
const meshOp = (id: string, title: Text, command: string, keys?: readonly string[], params?: Record<string, unknown>, panelTitle = title): Action =>
  action({
    id,
    title,
    group: 'mesh',
    keys,
    when: 'edit',
    command,
    covers: params === undefined,
    // What the user set as the default of the operation (settings) goes into the call; the action's own parameters win.
    run: () => runOp(command, withOpDefaults(command, params, useApp.getState().preferences), panelTitle),
  });

const toolActive = () => useUi.getState().knife !== null || useUi.getState().slide !== null;

/**
 * Starts the knife or the slide. One that runs is ended first: the slide is kept (it is a finished change), the knife
 * dropped (nothing was cut yet). A button that still has the focus from a click would take Enter for itself.
 */
async function runTool(start: () => void): Promise<void> {
  if (slideActive()) await confirmSlide();
  if (typeof document !== 'undefined' && document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
  start();
}

/** Enter: the knife cuts, the slide stays. */
const confirmTool = () => (slideActive() ? confirmSlide() : confirmKnife());

/** Escape: the knife is dropped, the slide taken back. */
const cancelTool = () => (slideActive() ? cancelSlide() : cancelKnife());

/** "Verschmelzen: Mitte" is just "Verschmelzen" in the panel, which shows the rest as a field. */
const mergeOp = (id: string, title: Text, command: string, params?: Record<string, unknown>): Action =>
  meshOp(id, title, command, undefined, params, (t) => t.actions.merge);

/** A mesh selection command (not undoable, no parameters). */
const meshSelect = (command: string, title: Text, keys: readonly string[]): Action =>
  action({
    id: command,
    title,
    group: 'mesh',
    keys,
    when: 'edit',
    command,
    covers: true,
    run: () => execute(command),
  });

const elementKeys = { vertex: '1', edge: '2', face: '3' } as const;

const hasSelection = () => selectDocState(useApp.getState()).selection.length > 0;

/** Runs `fn` on the selection, or tells the user that nothing is selected. */
function onSelection(fn: () => unknown) {
  return () => (hasSelection() ? fn() : notifyInfo(getT().toasts.nothingSelected));
}

const viewKeys: Partial<Record<ViewPreset, string>> = {
  front: 'Numpad1',
  back: 'Ctrl+Numpad1',
  right: 'Numpad3',
  left: 'Ctrl+Numpad3',
  top: 'Numpad7',
  bottom: 'Ctrl+Numpad7',
};

const toolKeys = { select: 'Q', move: 'G', rotate: 'R', scale: 'S' } as const;

/** Asks for confirmation if the document has unsaved changes, otherwise closes it right away. */
export function requestCloseDoc(id: string, lockConfirmed = false): unknown {
  const doc = useApp.getState().docs[id];
  if (!doc) return;
  // A document an agent works in is only closed after the user confirmed it (see LockedCloseDialog).
  if (doc.locked && !lockConfirmed) return useUi.setState({ lockedCloseId: id });
  if (doc.dirty) return useUi.setState({ closeDocId: id });
  return execute('document.close', { id });
}

/** A linked texture whose skipped painting keeps its document unsaved: write it by id, show its name. */
export interface KeptTexture {
  textureId: string;
  name: string;
  /** Why the save skipped it. */
  code: SkipCode;
}

/**
 * `onNotWritten` gets the names of the linked textures whose library file could not be written;
 * `onSavedAsCopy` the path of the copy a changed file was saved as instead; `onKeptUnsaved` the names of the linked
 * textures whose skipped painting keeps the document unsaved (saving again does not change that).
 */
export async function saveActiveDoc(
  saveAs = false,
  onNotWritten?: (textures: string[]) => void,
  onSavedAsCopy?: (path: string) => void,
  onKeptUnsaved?: (textures: KeptTexture[]) => void,
): Promise<boolean> {
  const id = useApp.getState().activeDocId;
  let failed: { textureId: string; location: string }[] = [];
  let kept: { textureId: string; location: string; code: SkipCode }[] = [];
  const saved = await saveProject({
    saveAs,
    onSavedAsCopy,
    onLibraryFailed: (list) => (failed = list),
    onLibraryNotWritten: notifyNotWritten,
    onLibraryUnsaved: (list) => (kept = list),
  });
  const doc = useApp.getState().docs[id];
  if (kept.length > 0) onKeptUnsaved?.(kept.map(({ textureId, location, code }) => ({ textureId, name: doc?.state.textures[textureId]?.name ?? location, code })));
  const notWritten = failed.map(({ textureId, location }) => doc?.state.textures[textureId]?.name ?? location);
  if (notWritten.length > 0) onNotWritten?.(notWritten);
  if (saved) notifySavedResult(doc, failed, doc?.name);
  return saved;
}

async function exportActiveDoc(format: ExportFormat) {
  if (await exportFile(format)) notifySuccess(getT().toasts.exported, getT().files.written(getT().files.formats[format]));
}

async function importIntoActiveDoc() {
  const result = await importFile();
  if (!result) return;
  notifySuccess(getT().files.imported, getT().files.importedObjects(result.objects.length));
  // What the file had but could not be imported; the texts come from the command, like error messages.
  // Dropped content has its own notice, raised by the command.
  const notes = result.warnings.slice(result.droppedContent ?? 0);
  if (notes.length > 0) notifyInfo(getT().files.importNotes(notes.length), notes.join(' '));
}

export const actions: readonly Action[] = [
  // Pixel-Malen (Minecraft): first, so that its keys win in the paint workspace of Minecraft documents.
  ...pixelActionDefs(),

  // Armatur: Pose-Modus und Knochen bearbeiten. Vor den Objektaktionen, deren Tasten (A, X, Entf, Strg+P, Alt+A, Tab) sie im jeweiligen Modus übernehmen.
  ...rigActions(action),

  // Datei
  action({ id: 'file.new', title: (t) => t.actions.new, group: 'file', keys: ['Ctrl+N'], inInputs: true, command: 'document.new', run: () => useUi.setState({ newDocOpen: true }) }),
  action({ id: 'file.open', title: (t) => t.actions.open, group: 'file', keys: ['Ctrl+O'], inInputs: true, run: () => openProject() }),
  action({ id: 'file.save', title: (t) => t.actions.save, group: 'file', keys: ['Ctrl+S'], inInputs: true, run: () => saveActiveDoc() }),
  action({ id: 'file.save_as', title: (t) => t.actions.saveAs, group: 'file', keys: ['Ctrl+Shift+S'], inInputs: true, run: () => saveActiveDoc(true) }),
  action({ id: 'file.open_java', title: (t) => t.modelImport.openModel, group: 'file', run: openModelDialog }),
  action({ id: 'file.import', title: (t) => t.files.import, group: 'file', command: 'import.file', formats: FREE_ONLY, run: importIntoActiveDoc }),
  action({ id: 'file.export_glb', title: (t) => t.actions.exportGlb, group: 'file', command: 'export.gltf', run: () => exportActiveDoc('glb') }),
  action({ id: 'file.export_gltf', title: (t) => t.actions.exportGltf, group: 'file', command: 'export.file', run: () => exportActiveDoc('gltf') }),
  ...(['obj', 'stl', 'ply', 'usdz'] as const).map((format) =>
    action({ id: `file.export_${format}`, title: (t) => t.files.exportAs(t.files.formats[format]), group: 'file', formats: FREE_ONLY, run: () => exportActiveDoc(format) }),
  ),
  action({ id: 'file.export_json', title: (t) => t.files.exportAs(t.files.formats.json), group: 'file', command: 'export.file', formats: MINECRAFT_ONLY, run: () => exportActiveDoc('json') }),
  action({ id: 'render.open', title: (t) => t.render.open, group: 'file', keys: ['Ctrl+R', 'F12'], inInputs: true, command: 'render.image', run: openRenderDialog }),
  action({ id: 'file.close', title: (t) => t.actions.close, group: 'file', keys: ['Ctrl+W'], inInputs: true, command: 'document.close', covers: true, run: () => requestCloseDoc(useApp.getState().activeDocId) }),
  ...shellActions(action),

  // Bearbeiten
  action({ id: 'edit.undo', title: (t) => t.actions.undo, group: 'edit', keys: ['Ctrl+Z'], command: 'history.undo', covers: true, run: () => execute('history.undo') }),
  action({ id: 'edit.redo', title: (t) => t.actions.redo, group: 'edit', keys: ['Ctrl+Shift+Z', 'Ctrl+Y'], command: 'history.redo', covers: true, run: () => execute('history.redo') }),
  action({ id: 'edit.duplicate', when: 'object', title: (t) => t.actions.duplicate, group: 'edit', keys: ['Ctrl+D', 'Shift+D'], command: 'scene.duplicate_objects', covers: true, run: onSelection(() => execute('scene.duplicate_objects')) }),
  action({ id: 'edit.delete', when: 'object', title: (t) => t.actions.delete, group: 'edit', keys: ['X', 'Delete'], command: 'scene.delete_objects', covers: true, run: onSelection(() => deleteObjects()) }),
  action({ id: 'edit.select_all', when: 'object', title: (t) => t.actions.selectAll, group: 'edit', keys: ['Ctrl+A', 'A'], command: 'scene.select_all', covers: true, run: () => execute('scene.select_all') }),
  action({ id: 'edit.deselect', when: 'object', title: (t) => t.actions.deselect, group: 'edit', keys: ['Alt+A'], run: () => execute('scene.select', { ids: [] }) }),
  action({ id: 'edit.group', when: 'object', title: (t) => t.grouping.group, group: 'edit', keys: ['Ctrl+G'], command: 'group.create', covers: true, run: groupSelection }),
  action({ id: 'edit.ungroup', when: 'object', title: (t) => t.grouping.ungroup, group: 'edit', keys: ['Ctrl+Shift+G'], command: 'group.ungroup', run: ungroupSelection }),
  action({ id: 'bake.open', when: 'object', title: (t) => t.bake.open, group: 'edit', run: openBakeDialog }),
  action({ id: 'edit.new_group', when: 'object', title: (t) => t.grouping.newEmpty, group: 'edit', run: () => newEmptyGroup() }),

  // Modus
  action({ id: 'mode.toggle', title: (t) => t.actions.toggleEditMode, group: 'mode', keys: ['Tab'], command: 'edit.toggle', covers: true, run: toggleEditMode }),
  // Also leaves pose mode and bone editing; mode.edit is not offered while bone editing runs (it would toggle it off).
  action({ id: 'mode.object', title: (t) => t.actions.objectMode, group: 'mode', command: 'edit.exit', covers: true, available: () => inEditMode() || inRig(), run: () => (inRig() ? exitRig() : execute('edit.exit')) }),
  action({ id: 'mode.edit', title: (t) => t.actions.editMode, group: 'mode', when: 'object', command: 'edit.enter', covers: true, available: () => !inRig('edit'), run: toggleEditMode }),
  ...elementModes.map((mode) =>
    action({
      id: `element.${mode}`,
      title: (t) => t.actions.elementMode(t.elements[mode].title),
      group: 'mode',
      keys: [elementKeys[mode]],
      when: 'edit',
      command: 'edit.set_element_mode',
      run: () => execute('edit.set_element_mode', { mode }),
    }),
  ),

  // Netz (edit mode)
  meshOp('mesh.extrude', (t) => t.actions.extrude, 'mesh.extrude', ['E']),
  meshOp('mesh.inset', (t) => t.actions.inset, 'mesh.inset', ['I']),
  meshOp('mesh.bevel', (t) => t.actions.bevel, 'mesh.bevel', ['Ctrl+B']),
  meshOp('mesh.loop_cut', (t) => t.actions.loopCut, 'mesh.loop_cut', ['Ctrl+R']),
  meshOp('mesh.subdivide', (t) => t.actions.subdivide, 'mesh.subdivide'),
  action({ id: 'mesh.merge_menu', title: (t) => t.actions.merge, group: 'mesh', keys: ['M'], when: 'edit', hidden: true, run: () => useUi.setState({ mergeMenuOpen: true }) }),
  mergeOp('mesh.merge_center', (t) => t.actions.mergeCenter, 'mesh.merge', { at: 'center' }),
  mergeOp('mesh.merge_first', (t) => t.actions.mergeFirst, 'mesh.merge', { at: 'first' }),
  mergeOp('mesh.merge_last', (t) => t.actions.mergeLast, 'mesh.merge', { at: 'last' }),
  mergeOp('mesh.merge_by_distance', (t) => t.actions.mergeByDistance, 'mesh.merge_by_distance'),
  meshOp('mesh.dissolve', (t) => t.actions.dissolve, 'mesh.dissolve', ['Ctrl+X']),
  meshOp('mesh.connect', (t) => t.actions.connect, 'mesh.connect', ['J']),
  meshOp('mesh.bridge', (t) => t.actions.bridge, 'mesh.bridge'),
  meshOp('mesh.rip', (t) => t.actions.rip, 'mesh.rip', ['V']),
  // Marked edges: the same two commands, each with and without `clear`.
  meshOp('mesh.mark_seam', (t) => t.actions.markSeam, 'mesh.mark_seam'),
  meshOp('mesh.clear_seam', (t) => t.actions.clearSeam, 'mesh.mark_seam', undefined, { clear: true }),
  meshOp('mesh.mark_sharp', (t) => t.actions.markSharp, 'mesh.mark_sharp'),
  meshOp('mesh.clear_sharp', (t) => t.actions.clearSharp, 'mesh.mark_sharp', undefined, { clear: true }),
  // The interactive tools: they start here, the viewport (viewport/editTools.ts) feeds them with clicks.
  action({ id: 'mesh.knife', title: (t) => t.actions.knife, group: 'mesh', keys: ['K'], when: 'edit', command: 'mesh.knife', run: () => runTool(startKnife) }),
  action({ id: 'mesh.slide', title: (t) => t.actions.slide, group: 'mesh', when: 'edit', command: 'mesh.slide', run: () => runTool(startSlide) }),
  action({ id: 'mesh.tool_confirm', title: (t) => t.actions.toolConfirm, group: 'mesh', keys: ['Enter'], when: 'edit', hidden: true, available: toolActive, run: confirmTool }),
  action({ id: 'mesh.tool_cancel', title: (t) => t.actions.toolCancel, group: 'mesh', keys: ['Escape'], when: 'edit', hidden: true, available: toolActive, run: cancelTool }),
  action({ id: 'mesh.tool_back', title: (t) => t.actions.toolBack, group: 'mesh', keys: ['Backspace'], when: 'edit', hidden: true, available: () => useUi.getState().knife !== null, run: removeLastKnifePoint }),
  meshOp('mesh.fill', (t) => t.actions.fill, 'mesh.fill', ['F']),
  meshOp('mesh.flip_normals', (t) => t.actions.flipNormals, 'mesh.flip_normals'),
  meshOp('mesh.delete', (t) => t.actions.delete, 'mesh.delete', ['X', 'Delete']),
  meshSelect('mesh.select_all', (t) => t.actions.selectAll, ['A', 'Ctrl+A']),
  meshSelect('mesh.select_none', (t) => t.actions.selectNone, ['Alt+A']),
  meshSelect('mesh.select_invert', (t) => t.actions.selectInvert, ['Ctrl+I']),
  meshSelect('mesh.select_linked', (t) => t.actions.selectLinked, ['Ctrl+L']),
  meshSelect('mesh.select_more', (t) => t.actions.selectMore, ['Ctrl+NumpadAdd']),
  meshSelect('mesh.select_less', (t) => t.actions.selectLess, ['Ctrl+NumpadSubtract']),

  // UV
  ...uvActions(action),

  // Malen
  ...paintActions(action),

  // Animation
  ...timelineActions(action),
  ...clipActions(action),

  // Hinzufügen
  action({ id: 'add.menu', title: (t) => t.actions.addMenu, group: 'add', keys: ['Shift+A'], hidden: true, run: () => useUi.setState({ addMenuOpen: true }) }),
  ...primitiveTypes.map((type) =>
    action({
      id: `add.${type}`,
      title: (t) => t.actions.addPrimitive(t.primitives[type]),
      group: 'add',
      formats: FREE_ONLY,
      // The new object is named in the UI language; the command's own default name is German.
      run: () => runOp('scene.add_primitive', { type, name: getT().primitives[type], ...newPrimitiveParams(type, useApp.getState().preferences) }, (t) => t.primitives[type]),
    }),
  ),
  action({
    id: 'add.text',
    title: (t) => t.actions.addPrimitive(t.shapes.text),
    group: 'add',
    formats: FREE_ONLY,
    run: () => runOp('scene.add_text', { text: getT().shapes.text }, (t) => t.shapes.text),
  }),

  // Minecraft Java
  ...minecraftActions(action),
  ...modelImportActions(action),

  // Asset generator
  ...studioActions(action),

  // Ansicht
  ...shadings.map((shading) =>
    action({
      id: `shading.${shading}`,
      title: (t) => t.actions.shading(t.shadings[shading]),
      group: 'view',
      run: () => execute('view.set_shading', { shading }),
    }),
  ),
  action({
    id: 'shading.cycle',
    title: (t) => t.actions.cycleShading,
    group: 'view',
    keys: ['Z'],
    command: 'view.set_shading',
    run: () => {
      const next = shadings[(shadings.indexOf(useApp.getState().shading) + 1) % shadings.length];
      return execute('view.set_shading', { shading: next });
    },
  }),
  ...viewPresets.map((preset) =>
    action({
      id: `view.${preset}`,
      title: (t) => t.actions.view(t.views[preset]),
      group: 'view',
      keys: viewKeys[preset] ? [viewKeys[preset]] : undefined,
      run: () => execute('view.set_view', { preset }),
    }),
  ),
  ...previewActions(action),
  // Renderer of the viewport (the switch in its top centre).
  action({ id: 'view.renderer_viewport', title: (t) => t.studioRender.actionViewport, group: 'view', command: 'view.set_renderer', run: () => execute('view.set_renderer', { renderer: 'viewport' }) }),
  action({ id: 'view.renderer_studio', title: (t) => t.studioRender.actionStudio, group: 'view', command: 'view.set_renderer', formats: FREE_ONLY, run: () => execute('view.set_renderer', { renderer: 'studio' }) }),
  action({ id: 'view.frame', title: (t) => t.actions.frame, group: 'view', keys: ['F', 'NumpadDecimal'], editKeys: ['NumpadDecimal'], command: 'view.frame', covers: true, run: () => execute('view.frame') }),
  action({ id: 'layout.manage', title: (t) => t.layout.manage, group: 'view', run: () => useLayout.setState({ manageOpen: true }) }),
  action({ id: 'layout.reset', title: (t) => t.layout.reset, group: 'view', run: resetLayout }),

  // Werkzeug
  ...tools.map((tool) =>
    action({
      id: `tool.${tool}`,
      title: (t) => t.actions.tool(t.tools[tool]),
      group: 'tool',
      keys: [toolKeys[tool]],
      // Elements are resized in the element panel; the scale gizmo would only bake into the box.
      formats: tool === 'scale' ? FREE_ONLY : undefined,
      run: () => execute('view.set_tool', { tool }),
    }),
  ),

  // Arbeitsbereich
  ...workspaces.map((workspace) =>
    action({
      id: `workspace.${workspace}`,
      title: (t) => t.actions.workspace(t.workspaces[workspace]),
      group: 'workspace',
      formats: workspace === 'display' ? MINECRAFT_ONLY : workspace === 'animation' || workspace === 'render' ? FREE_ONLY : undefined,
      run: () => execute('app.set_workspace', { workspace }),
    }),
  ),

  // Projekt
  action({ id: 'projects.toggle', title: (t) => t.projects.togglePanel, group: 'project', keys: ['Ctrl+Shift+E'], inInputs: true, run: togglePanel }),
  action({ id: 'library.toggle', title: (t) => t.library.togglePanel, group: 'project', keys: ['Ctrl+Shift+L'], inInputs: true, run: toggleLibraryPanel }),
  action({ id: 'history.toggle', title: (t) => t.history.togglePanel, group: 'view', keys: ['Ctrl+Shift+H'], inInputs: true, run: toggleHistoryPanel }),
  action({
    id: 'projects.save_into',
    title: (t) => t.projects.saveInto,
    group: 'project',
    available: () => activeProject() !== null,
    run: () => {
      setPanelOpen(true);
      useProjects.setState({ prompt: { kind: 'saveInto', dir: targetDir() } });
    },
  }),
  action({ id: 'projects.github', title: (t) => t.projects.cloneFromGitHub, group: 'project', run: () => useProjects.setState({ githubOpen: true }) }),
  action({ id: 'git.pull', title: (t) => t.projects.pull, group: 'project', available: () => useProjects.getState().status?.isRepo === true, run: pull }),
  action({ id: 'git.commit', title: (t) => t.projects.commitTitle, group: 'project', available: () => (useProjects.getState().status?.files.length ?? 0) > 0, run: () => useProjects.setState({ commitOpen: true }) }),
  action({ id: 'git.push', title: (t) => t.projects.push, group: 'project', available: () => useProjects.getState().status?.isRepo === true, run: push }),

  action({ id: 'preferences.open', title: (t) => t.actions.preferences, group: 'file', keys: ['Ctrl+,'], inInputs: true, run: () => openSettings() }),
  action({ id: 'palette.open', title: (t) => t.actions.palette, group: 'view', keys: ['Ctrl+K'], inInputs: true, hidden: true, run: () => useUi.setState((s) => ({ paletteOpen: !s.paletteOpen })) }),

  // Agent tools: script console, scene check, survey and gallery.
  ...agentToolActions(action),
  // Assets, instance sets, areas and scatter (ui/scene).
  ...sceneActions(action),
  // Parents and children: Ctrl+P, Alt+P, Shift+G, Add Empty (ui/scene/parentActions.ts).
  ...parentActions(action),
  // Keys that act while they are held (Space pans the pixel editor, Shift and Ctrl snap finer).
  ...holdActions(action),
];

const actionsById = new Map(actions.map((a) => [a.id, a]));

/** Commands and own commands, which can have shortcuts too (shortcuts/bindables.ts registers them). */
let extra: () => readonly Action[] = () => [];

export function setExtraBindables(source: () => readonly Action[]): void {
  extra = source;
  bindings = buildBindings(useKeymap.getState().overrides);
}

export const findAction = (id: string): Action | undefined => actionsById.get(id) ?? extra().find((a) => a.id === id);

/**
 * The action with this id. An id nobody knows (a stored shortcut or panel of another version) gives an
 * action that does nothing, so that it cannot take down the window.
 */
export function getAction(id: string): Action {
  return findAction(id) ?? { id, title: id, group: '', run: () => undefined };
}

/** Runs an action; failures end up in an error toast instead of an unhandled rejection. */
export async function runAction(id: string): Promise<void> {
  try {
    await getAction(id).run();
  } catch (error) {
    notifyError(error);
  }
}

/** `execute` for event handlers: errors become a toast. */
export function dispatch(id: string, params?: unknown): Promise<unknown> {
  return execute(id, params).catch(notifyError);
}

/** Unlinks a placed asset (the properties panel's button). */
export async function unlinkAsset(id: string): Promise<void> {
  const result = (await dispatch('asset.unlink', { ids: [id] })) as { warnings?: string[] } | undefined;
  // The texts come from the command, like error messages.
  if (result?.warnings) notifyInfo(getT().prefabs.unlink, result.warnings.join(' '));
}

// --- Shortcuts -------------------------------------------------------------------------------

interface Combo {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

function parseCombo(text: string): Combo {
  const parts = splitCombo(text);
  const key = parts.pop() ?? '';
  return { key: key.toLowerCase(), ctrl: parts.includes('Ctrl'), shift: parts.includes('Shift'), alt: parts.includes('Alt') };
}

/** Label for a combo in the current UI language: "Ctrl+Shift+Z" becomes "Strg+Umschalt+Z" in German. */
export function formatCombo(text: string): string {
  const { numpad, ...keys } = getT().keys;
  const names = { ...keys, ...getT().shortcuts.triggers };
  return splitCombo(text)
    .map((part) => (names as Record<string, string>)[part] ?? part.replace(/^Numpad/, numpad))
    .join('+');
}

/** Label of an action's primary shortcut in the given mode, or undefined if it has none there. */
export function comboLabel(action: Action, edit: boolean): string | undefined {
  if (edit && action.when === 'object') return undefined;
  const editKeys = edit ? editModeKeys(action) : undefined;
  // The user's keys apply in edit mode too, but a key the mode gives to another action (F: Fill) is not this one's.
  const key = editKeys ? editKeys.find((k) => !takenInEditMode(action, k)) : effectiveKeys(action)?.[0];
  return key ? formatCombo(key) : undefined;
}

/** Whether edit mode runs another action for this combo (ranked as in `matchShortcut`). */
function takenInEditMode(action: Action, text: string): boolean {
  const combo = parseCombo(text);
  const first = best(
    bindings.filter((b) => b.mode === 'edit' && b.combo.key === combo.key && b.combo.ctrl === combo.ctrl && b.combo.shift === combo.shift && b.combo.alt === combo.alt),
  );
  return first !== undefined && first.action !== action;
}

/**
 * Shortcut label of an action in the current mode and UI language. Not reactive: call it while rendering
 * something that re-renders on mode and language changes (or only exists while it is open, like a menu).
 */
export function shortcutLabel(actionId: string): string | undefined {
  return comboLabel(getAction(actionId), inEditMode());
}

type Mode = 'object' | 'edit';

/** The keys of an action in edit mode: its own `editKeys`, unless the user assigned keys, which then apply there too. */
function editModeKeys(action: Action, overrides: KeymapOverrides = useKeymap.getState().overrides): readonly string[] | undefined {
  if (!action.editKeys) return undefined;
  return Object.hasOwn(overrides, action.id) ? overrides[action.id] : defaultKeys(action.id, action.editKeys);
}

function buildBindings(overrides: KeymapOverrides) {
  return [...actions, ...extra()].flatMap((action) => {
    if (action.disabled) return [];
    // A key is the user's own when it is stored and none of the action's defaults.
    const defaults = Object.hasOwn(overrides, action.id)
      ? [...(defaultKeys(action.id, action.keys) ?? []), ...(defaultKeys(action.id, action.editKeys) ?? [])].map((k) => normalizeCombo(k).toLowerCase())
      : null;
    const bind = (keys: readonly string[] | undefined, mode: Mode | undefined) =>
      (keys ?? []).map((k) => ({ combo: parseCombo(k), loose: !!action.escapeWithModifiers && normalizeCombo(k) === 'Escape', action, mode, contexts: contextsOf(action, mode), assigned: !!defaults && !defaults.includes(normalizeCombo(k).toLowerCase()) }));
    return [...bind(effectiveKeys(action, overrides), action.when ?? (action.editKeys ? 'object' : undefined)), ...bind(editModeKeys(action, overrides), 'edit')];
  });
}

// Rebuilt whenever the user changes a shortcut or the preset (keymap.ts).
let bindings = buildBindings(useKeymap.getState().overrides);
useKeymap.subscribe((state) => {
  bindings = buildBindings(state.overrides);
});

/** The part of the Keyboard Map API (`navigator.keyboard.getLayoutMap()`) the Option matching needs. */
export interface LayoutMap {
  get(code: string): string | undefined;
}

// Option+letter is matched by the layout's base character of the physical key. Chromium (WebView2) offers the
// Keyboard Map API; Safari/WKWebView on macOS does not, and there the match falls back to assuming a QWERTY
// layout (event.code "KeyA" is "a"), which is wrong on e.g. AZERTY or QWERTZ for the keys that differ.
let layoutMap: LayoutMap | null = null;

/** Replaces the cached layout map (tests inject one; null restores the QWERTY fallback). */
export function setLayoutMap(map: LayoutMap | null): void {
  layoutMap = map;
}

type KeyboardApi = { getLayoutMap?(): Promise<LayoutMap>; addEventListener?(type: 'layoutchange', listener: () => void): void };

function loadLayoutMap(keyboard: KeyboardApi): void {
  keyboard
    .getLayoutMap?.()
    .then((map) => {
      layoutMap = map;
    })
    .catch(() => {});
}

if (typeof navigator !== 'undefined') {
  const keyboard = (navigator as Navigator & { keyboard?: KeyboardApi }).keyboard;
  if (keyboard?.getLayoutMap) {
    loadLayoutMap(keyboard);
    keyboard.addEventListener?.('layoutchange', () => loadLayoutMap(keyboard));
  }
}

/** Single printed symbols ("?", "#") already include Shift on many layouts, so Shift is not compared for them. */
const isSymbol = (key: string) => key.length === 1 && !/[a-z0-9 ]/.test(key);

/** The binding that wins (`bindingScore`), the first of the list among equals. */
function best(candidates: ReturnType<typeof buildBindings>) {
  let winner: (typeof candidates)[number] | undefined;
  let score = 0;
  for (const binding of candidates) {
    const next = bindingScore(binding.contexts, binding.assigned);
    if (next > score) [winner, score] = [binding, next];
  }
  return winner;
}

type KeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/**
 * With Option/Alt held, macOS types another character (Option+A is "å"): compare the physical key instead.
 * Only when Option produced a non-ASCII character: a letter key (AZERTY Alt+Q) or AltGr (Ctrl+Alt) keeps its own meaning.
 */
function altCodeMatch(comboKey: string, event: KeyEvent): boolean {
  if (!event.altKey || event.ctrlKey || /^[a-z0-9]$/i.test(event.key) || !/^[a-z0-9]$/.test(comboKey)) return false;
  // The layout's own base character for this physical key (AZERTY: KeyQ is "a"), when the browser can tell.
  const base = layoutMap?.get(event.code)?.toLowerCase();
  if (base && /^[a-z0-9]$/.test(base)) return base === comboKey;
  const code = event.code.toLowerCase();
  return code === (/\d/.test(comboKey) ? `digit${comboKey}` : `key${comboKey}`);
}

/** Whether a key press is this combo (modifiers and key), whatever action it belongs to. */
function comboFits(combo: Combo, event: KeyEvent, anyModifiers = false): boolean {
  const code = event.code.toLowerCase();
  return (
    (anyModifiers || (combo.ctrl === (event.ctrlKey || event.metaKey) && (isSymbol(combo.key) || combo.shift === event.shiftKey) && combo.alt === event.altKey)) &&
    // Numpad keys only match numpad bindings: "1" picks vertex mode, "Num 1" the front view.
    (combo.key.startsWith('numpad') ? combo.key === code : !code.startsWith('numpad') && (combo.key === event.key.toLowerCase() || altCodeMatch(combo.key, event)))
  );
}

/**
 * Whether a key press is one of the keys this action has now (the user's, the preset's or its own). For widgets
 * that handle a key of their own, such as a focused layer row: the action's context and availability are not
 * asked, only the format of the document and the keys, so the user's keymap decides what the widget reacts to.
 * It sees key events only: a mouse button or wheel trigger given to such an action never reaches the widget.
 */
export function matchesAction(event: KeyEvent, id: string): boolean {
  const action = findAction(id);
  return !!action && !action.hold && isAllowedHere(action) && bindings.some((b) => b.action.id === id && comboFits(b.combo, event, b.loose));
}

/** The action bound to a key event, or to a mouse or wheel trigger of the same shape, if any. */
export function matchShortcut(event: KeyEvent): Action | undefined {
  return oneShot(event)?.action;
}

/** The binding of the one-shot action a key press runs. Hold actions have a path of their own (`matchHold`). */
function oneShot(event: KeyEvent) {
  const mode: Mode = inEditMode() ? 'edit' : 'object';
  const fits = ({ combo, loose, action }: (typeof bindings)[number]) => !action.hold && isAllowedHere(action) && (action.available?.() ?? true) && comboFits(combo, event, loose);
  return best(bindings.filter((b) => (b.mode === mode || b.mode === undefined) && fits(b)));
}

// --- Hold keys -------------------------------------------------------------------------------

type HoldEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

const modifierKeys: Record<string, HoldModifier> = { shift: 'shift', ctrl: 'ctrl', control: 'ctrl', meta: 'ctrl', cmd: 'ctrl', alt: 'alt' };

/** The modifier a key event is the press of (by its physical key; the name when the browser gave no code), or undefined. */
export function modifierOfEvent(event: Pick<KeyboardEvent, 'key' | 'code'>): HoldModifier | undefined {
  const code = event.code.replace(/(Left|Right)$/, '');
  return modifierKeys[(code || event.key).toLowerCase()];
}

/** The physical key of an event, for releasing: what goes up is the key that went down. */
export const physicalKeyOf = (event: Pick<KeyboardEvent, 'key' | 'code'>): string => event.code || event.key;

/**
 * The character the PHYSICAL key stands for on the user's layout: a German keyboard's Y key (`code` "KeyZ" on a
 * QWERTY map) is "z" there. The layout map says so where the browser has one; without it the typed character is
 * the best there is.
 */
function physicalChar(event: HoldEvent): string {
  if (event.code === 'Space') return ' ';
  const base = event.code ? layoutMap?.get(event.code)?.toLowerCase() : undefined;
  return base ?? event.key.toLowerCase();
}

/** Whether a key down starts a hold with this combo: its physical key, and the modifiers the combo names. Others may be down. */
function holdFits(combo: Combo, event: HoldEvent): boolean {
  const own = modifierKeys[combo.key];
  // A lone modifier is that key itself (any side): the other modifiers of the combo must be down besides it.
  const held = { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey, alt: event.altKey };
  const needs = { ctrl: combo.ctrl && own !== 'ctrl', shift: combo.shift && own !== 'shift', alt: combo.alt && own !== 'alt' };
  if ((needs.ctrl && !held.ctrl) || (needs.shift && !held.shift) || (needs.alt && !held.alt)) return false;
  return own ? modifierOfEvent(event) === own : physicalChar(event) === combo.key && modifierOfEvent(event) === undefined;
}

/** The hold a key down starts, and the modifier when its key is a lone one; undefined when it starts none. */
export function matchHold(event: HoldEvent): { action: Action; modifier?: HoldModifier } | undefined {
  const fits = ({ combo, action, contexts: ids }: (typeof bindings)[number]) =>
    !!action.hold && isAllowedHere(action) && (action.available?.() ?? true) && ids.some((id) => contexts[id].active()) && holdFits(combo, event);
  const found = best(bindings.filter(fits));
  if (!found) return undefined;
  // A one-shot action that is stronger on the same key keeps it (the shortcut list ranks holds like every other action):
  // a hold the user put on G does not take Move away in edit mode, but a user key beats a default one as always.
  const shot = oneShot(event);
  if (shot && bindingScore(shot.contexts, shot.assigned) > bindingScore(found.contexts, found.assigned)) return undefined;
  return { action: found.action, modifier: modifierKeys[found.combo.key] };
}
