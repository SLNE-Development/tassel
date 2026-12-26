import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let actions: readonly Action[];
let matchShortcut: (typeof import('../actions'))['matchShortcut'];
let execute: (typeof import('../../app/store'))['execute'];
let useApp: (typeof import('../../app/store'))['useApp'];
let pixel: readonly Action[];

beforeAll(async () => {
  ({ actions, matchShortcut } = await import('../actions'));
  ({ execute, useApp } = await import('../../app/store'));
  pixel = (await import('./pixelActions')).pixelActionDefs();
}, 60_000);

/** The keyboard event a combo like "Ctrl+Alt+[" stands for. */
function press(combo: string): KeyboardEvent {
  // "+" and "Ctrl++" are the plus key.
  const plus = combo.endsWith('+');
  const parts = (plus ? combo.slice(0, -1) : combo).split('+').filter(Boolean);
  const key = plus ? '+' : parts.pop()!;
  return { key: key.length === 1 ? key.toLowerCase() : key, code: key, ctrlKey: parts.includes('Ctrl'), metaKey: false, shiftKey: parts.includes('Shift'), altKey: parts.includes('Alt') } as KeyboardEvent;
}

const resolve = (combo: string) => matchShortcut(press(combo))?.id;

describe('shortcuts of the pixel actions', () => {
  it('wins every one of its keys in the paint workspace of a Minecraft document', async () => {
    await execute('document.new', { format: 'minecraft_java' });
    useApp.setState({ workspace: 'paint' });
    // Zoom, fit and cancel ask the editor on screen, and cancel needs a stroke: a stand-in editor that is painting.
    const { registerPixelEditor } = await import('./pixelEditorControl');
    const unregister = registerPixelEditor({ hovered: () => true, zoomBy: () => {}, fit: () => {}, stroking: () => true, cancelStroke: () => {} });
    try {
      // The keys of a focused layer row are the row's own (rowKeys.ts), not global.
      const bound = pixel.filter((a) => !a.id.includes('.layer_row_')).flatMap((a) => (a.keys ?? []).map((k) => [k, a.id] as const));
      expect(bound.length).toBeGreaterThan(10);
      for (const [combo, id] of bound) expect(resolve(combo), combo).toBe(id);
    } finally {
      unregister();
    }
  });

  it('offers cancel only during a stroke and zoom and fit only with an editor on screen', async () => {
    await execute('document.new', { format: 'minecraft_java' });
    useApp.setState({ workspace: 'paint' });
    const { registerPixelEditor } = await import('./pixelEditorControl');
    expect(resolve('Escape')).toBeUndefined();
    expect(resolve('+')).toBeUndefined();
    const homeBefore = resolve('Home');
    let stroking = false;
    const calls: string[] = [];
    const unregister = registerPixelEditor({ hovered: () => true, zoomBy: (d) => calls.push(`zoom ${d}`), fit: () => calls.push('fit'), stroking: () => stroking, cancelStroke: () => calls.push('cancel') });
    try {
      expect(resolve('Escape')).toBeUndefined();
      expect(resolve('+')).toBe('pixel.zoom_in');
      expect(resolve('NumpadAdd')).toBe('pixel.zoom_in');
      expect(resolve('-')).toBe('pixel.zoom_out');
      expect(resolve('NumpadSubtract')).toBe('pixel.zoom_out');
      // With an editor on screen Home fits it; without one (above) it is not offered, so nothing of the old keys changes.
      expect(homeBefore).not.toBe('pixel.fit');
      expect(resolve('Home')).toBe('pixel.fit');
      stroking = true;
      expect(resolve('Escape')).toBe('pixel.cancel_stroke');
      // The old handler took any Escape: with a modifier held too.
      for (const combo of ['Shift+Escape', 'Alt+Escape', 'Ctrl+Escape', 'Ctrl+Shift+Escape']) expect(resolve(combo), combo).toBe('pixel.cancel_stroke');
      for (const id of ['pixel.zoom_in', 'pixel.zoom_out', 'pixel.fit', 'pixel.cancel_stroke']) await actions.find((a) => a.id === id)!.run();
      expect(calls).toEqual(['zoom 1', 'zoom -1', 'fit', 'cancel']);
    } finally {
      unregister();
    }
  });

  it('leaves the edit keys to the element actions in other workspaces', async () => {
    await execute('document.new', { format: 'minecraft_java' });
    useApp.setState({ workspace: 'modeling' });
    expect(resolve('X')).toBe('edit.delete');
    expect(resolve('Delete')).toBe('edit.delete');
    expect(resolve('Ctrl+A')).toBe('edit.select_all');
    expect(resolve('Ctrl+D')).toBe('edit.duplicate');
  });

  it('leaves the paint keys to the brush in a free document', async () => {
    await execute('document.new', {});
    useApp.setState({ workspace: 'paint' });
    const bound = actions.filter((a) => a.id.startsWith('paint.') && !a.id.includes('.layer_row_')).flatMap((a) => (a.keys ?? []).map((k) => [k, a.id] as const));
    expect(bound.length).toBeGreaterThan(5);
    for (const [combo, id] of bound) expect(resolve(combo), combo).toBe(id);
  });
});
