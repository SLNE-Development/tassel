import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplaySlot } from '../../core/minecraft/display';

// The UI modules read `window` while loading (the pointer position of the unwrap menu); tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const toast = vi.hoisted(() => ({ notifyError: vi.fn(), notifySuccess: vi.fn(), notifyInfo: vi.fn() }));
vi.mock('../toast', async (original) => ({ ...(await original<typeof import('../toast')>()), ...toast }));

let execute: (typeof import('../../app/store'))['execute'];
let useApp: (typeof import('../../app/store'))['useApp'];
let savePreset: (typeof import('./presetDialog'))['savePreset'];
let toggleSlot: (typeof import('./presetDialog'))['toggleSlot'];

beforeAll(async () => {
  ({ execute, useApp } = await import('../../app/store'));
  ({ savePreset, toggleSlot } = await import('./presetDialog'));
}, 60_000);

beforeEach(() => vi.clearAllMocks());

/** What the checkbox does: React runs the state updater after the handler, when `currentTarget` is null again. */
function click(list: DisplaySlot[], slot: DisplaySlot, checked: boolean): DisplaySlot[] {
  const event: { currentTarget: { checked: boolean } } = { currentTarget: { checked } };
  let update: (list: DisplaySlot[]) => DisplaySlot[] = (l) => l;
  toggleSlot(event, slot, (u) => (update = u));
  event.currentTarget = null as never;
  return update(list);
}

describe('the slot checkboxes of the preset dialog', () => {
  it('adds and removes a slot', () => {
    expect(click(['gui'], 'head', true)).toEqual(['gui', 'head']);
    expect(click(['gui', 'head'], 'gui', false)).toEqual(['head']);
  });
});

describe('saving a display preset', () => {
  beforeAll(async () => {
    await execute('document.new', { format: 'minecraft_java' });
  });

  it('shows only the error and stays open when the chosen slots are not set', async () => {
    const close = vi.fn();
    await savePreset('Test', ['gui'], close);
    expect(toast.notifyError).toHaveBeenCalledTimes(1);
    expect(toast.notifySuccess).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(useApp.getState().preferences.displayPresets).toEqual([]);
  });

  it('saves, reports success and closes', async () => {
    await execute('display.set_slot', { slot: 'gui', rotation: [30, 225, 0] });
    const close = vi.fn();
    await savePreset('Test', ['gui'], close);
    expect(toast.notifyError).not.toHaveBeenCalled();
    expect(toast.notifySuccess).toHaveBeenCalledWith('Test');
    expect(close).toHaveBeenCalledTimes(1);
    expect(useApp.getState().preferences.displayPresets.map((p) => p.name)).toEqual(['Test']);
  });
});
