// The layer rows of the paint panel: what their keys do, and where the focus goes when a row vanishes.
import { act, type ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom, type TestElement } from '../testDom';

const dom = installDom();

// Menus, tooltips and sliders need a real DOM; only the rows matter here.
vi.mock('../Tip', () => ({ Tip: ({ children }: { children: ReactNode }) => children }));
vi.mock('../controls', () => ({ PickMenu: () => null, Segmented: () => null }));
vi.mock('../materialControls', () => ({ UnitSlider: () => null }));
vi.mock('../ScrubField', () => ({ ScrubField: () => null }));
vi.mock('../textureFiles', () => ({ useThumbnail: () => null }));

let store: typeof import('../../app/store');
let paint: typeof import('./paintStore');
let panel: typeof import('./PaintPanel');
let keymap: typeof import('../keymap');
let uiStore: typeof import('../uiStore');
let createRoot: typeof import('react-dom/client').createRoot;

beforeAll(async () => {
  store = await import('../../app/store');
  paint = await import('./paintStore');
  panel = await import('./PaintPanel');
  keymap = await import('../keymap');
  uiStore = await import('../uiStore');
  createRoot = (await import('react-dom/client')).createRoot;
  store.services.imaging = (await import('../../imaging/service')).createImagingService();
  vi.stubGlobal('createImageBitmap', () => new Promise(() => {}));
}, 120_000);

/** A mounted panel over a cube whose texture has the layers Base, Two, Three (rows from the top: Three, Two, Base). */
async function mount() {
  const { execute, useApp } = store;
  await execute('document.new', {});
  const { id: objectId } = (await execute('scene.add_primitive', { type: 'cube' })) as { id: string };
  const { id: materialId } = (await execute('material.create', { name: 'm', assignTo: [objectId] })) as { id: string };
  await execute('uv.unwrap', { objectId, method: 'smart' });
  const { id: textureId } = (await execute('paint.create_texture', { name: 't', width: 16, height: 16, materialId, slot: 'baseColor' })) as { id: string };
  for (const name of ['Two', 'Three']) await execute('paint.add_layer', { textureId, name });
  await execute('scene.select', { ids: [objectId] });
  useApp.setState({ workspace: 'paint' });
  paint.usePaint.setState({ slot: 'baseColor' });
  const container = dom.container();
  await act(async () => createRoot(container as unknown as Element).render(<panel.PaintPanel />));
  const rows = () => elements(container, 'li');
  const layers = () => store.selectDocState(useApp.getState()).textures[textureId].layers!.map((l) => l.name);
  return { rows, layers, textureId };
}

/** A key on a row; says whether the row claimed it. */
async function press(row: TestElement, key: string, code = key) {
  let claimed = false;
  const nativeEvent = { key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  await act(async () => fire(row, 'onKeyDown', { ...nativeEvent, nativeEvent, repeat: false, target: row, preventDefault: () => (claimed = true) }));
  return claimed;
}

const focusSpy = (row: TestElement) => vi.spyOn(row, 'focus');
const focusOn = (row: TestElement | null) => Object.assign(document, { activeElement: row });

describe('a layer row of the paint panel', () => {
  it('deletes its layer with Delete', async () => {
    const { rows, layers } = await mount();
    expect(await press(rows()[1], 'Delete')).toBe(true);
    await vi.waitFor(() => expect(layers()).toEqual(['Base', 'Three']));
  });

  it('does not let a rebound delete key reach the object', async () => {
    const { rows, layers } = await mount();
    keymap.useKeymap.setState({ overrides: { 'edit.delete': ['Backspace'] } });
    expect(await press(rows()[1], 'Backspace')).toBe(true);
    expect(layers()).toHaveLength(3);
    // Layer remove keeps its own default.
    expect(await press(rows()[1], 'Delete')).toBe(true);
    await vi.waitFor(() => expect(layers()).toEqual(['Base', 'Three']));
    keymap.useKeymap.setState({ overrides: {} });
  });

  it('deletes with the key the user gave, and Delete then neither deletes the layer nor the object', async () => {
    const { rows, layers } = await mount();
    keymap.useKeymap.setState({ overrides: { 'paint.layer_row_remove': ['Backspace'] } });
    // Delete is still the object's key: the row claims it, and nothing happens to the layer.
    expect(await press(rows()[1], 'Delete')).toBe(true);
    expect(await press(rows()[1], 'x')).toBe(true);
    expect(layers()).toHaveLength(3);
    expect(await press(rows()[1], 'Backspace')).toBe(true);
    await vi.waitFor(() => expect(layers()).toEqual(['Base', 'Three']));
    keymap.useKeymap.setState({ overrides: {} });
  });

  it('does not delete at all once the key is taken away', async () => {
    const { rows, layers } = await mount();
    keymap.useKeymap.setState({ overrides: { 'paint.layer_row_remove': [], 'edit.delete': [] } });
    expect(await press(rows()[1], 'Delete')).toBe(false);
    expect(layers()).toHaveLength(3);
    keymap.useKeymap.setState({ overrides: {} });
  });

  it('starts renaming with F2, or with the key the user gave', async () => {
    const { rows } = await mount();
    const nameField = () => elements(rows()[1], 'input').length;
    expect(nameField()).toBe(0);
    expect(await press(rows()[1], 'F2')).toBe(true);
    expect(nameField()).toBe(1);
  });

  it('renames with the key the user gave, and F2 no longer does', async () => {
    const { rows } = await mount();
    keymap.useKeymap.setState({ overrides: { 'paint.layer_row_rename': ['R'] } });
    // F2 is the object's rename key again: the row claims it, and neither the layer nor the object is renamed.
    expect(await press(rows()[1], 'F2')).toBe(true);
    expect(elements(rows()[1], 'input')).toHaveLength(0);
    expect(uiStore.useUi.getState().renamingId).toBeNull();
    expect(await press(rows()[1], 'r')).toBe(true);
    expect(elements(rows()[1], 'input')).toHaveLength(1);
    keymap.useKeymap.setState({ overrides: {} });
  });

  it('hands the focus to a neighbour when it vanishes some other way', async () => {
    const { rows, textureId } = await mount();
    const [three, two] = rows();
    const next = focusSpy(two);
    focusOn(three);
    const top = store.selectDocState(store.useApp.getState()).textures[textureId].layers![2].id;
    // Merge down, undo and an agent all end like this.
    await act(async () => void (await store.execute('paint.merge_down', { textureId, layerId: top })));
    expect(next).toHaveBeenCalled();
    focusOn(null);
  });

  it('leaves the focus alone when another row vanishes', async () => {
    const { rows, textureId } = await mount();
    const spies = rows().map(focusSpy);
    const top = store.selectDocState(store.useApp.getState()).textures[textureId].layers![2].id;
    await act(async () => void (await store.execute('paint.remove_layer', { textureId, layerId: top })));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
