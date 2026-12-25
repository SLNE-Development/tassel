// The order in which the source is opened and closed on the Rust side, whose commands run off the main thread.
import { describe, expect, it, vi } from 'vitest';
import { useApp } from '../app/store';

const calls: { command: string; path?: string; finish: () => void }[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: (command: string, args: { path?: string } = {}) =>
    new Promise((resolve) => calls.push({ command, path: args.path, finish: () => resolve({ kind: 'folder', namespaces: [] }) })),
}));

const { initMinecraftAssets, minecraftAssetsStatus } = await import('./index');

const settle = () => new Promise((resolve) => setTimeout(resolve));
const choose = (path: string) => useApp.setState((app) => ({ preferences: { ...app.preferences, minecraftAssets: path } }));
const sent = () => calls.map((c) => [c.command, c.path]);

describe('opening the Minecraft assets', () => {
  it('sends the next open or close only when the one before has finished', async () => {
    choose('/a');
    initMinecraftAssets();
    await settle();
    choose('');
    choose('/b');
    await settle();
    expect(sent()).toEqual([['mc_assets_open', '/a']]);
    calls[0]!.finish();
    await settle();
    expect(sent().at(-1)).toEqual(['mc_assets_close', undefined]);
    calls[1]!.finish();
    await settle();
    calls[2]!.finish();
    await settle();
    expect(sent().at(-1)).toEqual(['mc_assets_open', '/b']);
    expect(minecraftAssetsStatus()).toMatchObject({ state: 'ready', path: '/b' });
  });
});
