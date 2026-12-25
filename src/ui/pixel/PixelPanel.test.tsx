// The layer rows of the pixel panel: F2 renames, and no key reaches the object.
import { act, type ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom, type TestElement } from '../testDom';

const dom = installDom();

// Menus, tooltips, sliders and the other parts of the panel need a real DOM; only the rows matter here.
vi.mock('../Tip', () => ({ Tip: ({ children }: { children: ReactNode }) => children }));
vi.mock('../controls', () => ({ PickMenu: () => null }));
vi.mock('../materialControls', () => ({ UnitSlider: () => null }));
vi.mock('../textureFiles', () => ({ useThumbnail: () => null }));
vi.mock('./AnimationPanel', () => ({ AnimationPanel: () => null }));
vi.mock('./ColorPanel', () => ({ ColorPanel: () => null }));
vi.mock('./ImageMenu', () => ({ ImageMenu: () => null }));

let store: typeof import('../../app/store');
let panel: typeof import('./PixelPanel');
let actions: typeof import('../actions');
let keymap: typeof import('../keymap');
let createRoot: typeof import('react-dom/client').createRoot;

beforeAll(async () => {
  store = await import('../../app/store');
  actions = await import('../actions');
  panel = await import('./PixelPanel');
  keymap = await import('../keymap');
  createRoot = (await import('react-dom/client')).createRoot;
  store.services.imaging = (await import('../../imaging/service')).createImagingService();
}, 120_000);

async function mount() {
  await store.execute('document.new', { format: 'minecraft_java' });
  const { id } = (await store.execute('paint.create_texture', { name: 'skin', width: 16, height: 16 })) as { id: string };
  await store.execute('paint.add_layer', { textureId: id, name: 'Top' });
  store.useApp.setState({ workspace: 'paint' });
  const container = dom.container();
  await act(async () => createRoot(container as unknown as Element).render(<panel.PixelPanel />));
  // The texture list's rows have no key handler of their own.
  const row = () => elements(container, 'li').find((li) => li.getAttribute('tabindex') === '0')!;
  return { container, row };
}

const event = (key: string, code = key) => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }) as KeyboardEvent;

/** A key on a row; says whether the row claimed it. */
async function press(row: TestElement, key: string, code = key) {
  let claimed = false;
  const nativeEvent = event(key, code);
  await act(async () => fire(row, 'onKeyDown', { ...nativeEvent, key, nativeEvent, target: row, preventDefault: () => (claimed = true) }));
  return claimed;
}

describe('a layer row of the pixel panel', () => {
  it('renames the layer with F2', async () => {
    const { container, row } = await mount();
    expect(await press(row(), 'F2')).toBe(true);
    expect(elements(container, 'input')).toHaveLength(1);
  });

  it('renames with the key the user gave, and F2 no longer does', async () => {
    const { container, row } = await mount();
    keymap.useKeymap.setState({ overrides: { 'pixel.layer_row_rename': ['R'] } });
    // F2 is the object's rename key again: the row claims it, and no name field opens.
    expect(await press(row(), 'F2')).toBe(true);
    expect(elements(container, 'input')).toHaveLength(0);
    expect(await press(row(), 'r', 'KeyR')).toBe(true);
    expect(elements(container, 'input')).toHaveLength(1);
    keymap.useKeymap.setState({ overrides: {} });
  });

  it('leaves Delete and X to the pixel actions, and claims a key that would delete the object', async () => {
    const { row } = await mount();
    const match = (key: string, code = key) => actions.matchShortcut(event(key, code))?.id;
    expect([match('Delete'), match('x', 'KeyX')]).toEqual(['pixel.clear_selection', 'pixel.swap_colors']);
    expect([await press(row(), 'Delete'), await press(row(), 'x', 'KeyX')]).toEqual([false, false]);

    keymap.useKeymap.setState({ overrides: { 'edit.delete': ['Backspace'] } });
    expect(await press(row(), 'Backspace')).toBe(true);
    keymap.useKeymap.setState({ overrides: {} });
  });
});
