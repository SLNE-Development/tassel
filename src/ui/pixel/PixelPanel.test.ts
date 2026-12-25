import { beforeAll, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let actions: typeof import('../actions');
let panel: typeof import('./PixelPanel');
let store: typeof import('../../app/store');

beforeAll(async () => {
  store = await import('../../app/store');
  actions = await import('../actions');
  panel = await import('./PixelPanel');
}, 120_000);

const press = (key: string, code: string) => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }) as KeyboardEvent;

/** A key on a pixel layer row, and whether the row claimed it. */
function claimed(key: string, code: string): boolean {
  let prevented = false;
  panel.keepObject({ nativeEvent: press(key, code), preventDefault: () => (prevented = true) } as unknown as Parameters<typeof panel.keepObject>[0]);
  return prevented;
}

describe('Delete and X on a pixel layer row', () => {
  it('leaves them to the pixel actions, and claims a key that would delete the object', async () => {
    await store.execute('document.new', { format: 'minecraft_java' });
    store.useApp.setState({ workspace: 'paint' });
    const { useKeymap } = await import('../keymap');
    const match = (key: string, code: string) => actions.matchShortcut(press(key, code))?.id;
    expect([match('Delete', 'Delete'), match('x', 'KeyX')]).toEqual(['pixel.clear_selection', 'pixel.swap_colors']);
    expect([claimed('Delete', 'Delete'), claimed('x', 'KeyX')]).toEqual([false, false]);

    useKeymap.setState({ overrides: { 'pixel.clear_selection': [], 'pixel.swap_colors': [] } });
    expect([claimed('Delete', 'Delete'), claimed('x', 'KeyX')]).toEqual([true, true]);
    useKeymap.setState({ overrides: {} });
  });
});
