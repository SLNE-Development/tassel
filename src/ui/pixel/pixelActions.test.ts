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
  const parts = combo.split('+');
  const key = parts.pop()!;
  return { key: key.length === 1 ? key.toLowerCase() : key, code: key, ctrlKey: parts.includes('Ctrl'), metaKey: false, shiftKey: parts.includes('Shift'), altKey: parts.includes('Alt') } as KeyboardEvent;
}

const resolve = (combo: string) => matchShortcut(press(combo))?.id;

describe('shortcuts of the pixel actions', () => {
  it('wins every one of its keys in the paint workspace of a Minecraft document', async () => {
    await execute('document.new', { format: 'minecraft_java' });
    useApp.setState({ workspace: 'paint' });
    // The keys of a focused layer row are the row's own (rowKeys.ts), not global.
    const bound = pixel.filter((a) => !a.id.includes('.layer_row_')).flatMap((a) => (a.keys ?? []).map((k) => [k, a.id] as const));
    expect(bound.length).toBeGreaterThan(10);
    for (const [combo, id] of bound) expect(resolve(combo), combo).toBe(id);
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
