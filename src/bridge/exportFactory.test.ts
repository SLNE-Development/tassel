// The export dialog must not overwrite the machine data of a factory model, which Tessel no longer reads.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../app/store';
import { createAppState } from '../core/state';

const invoked: string[] = [];
let chosen = '';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string) => void invoked.push(command),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => null, save: async () => chosen }));

const { exportFile } = await import('./files');

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  await execute('document.new', { name: 'gear', format: 'minecraft_java' });
  await execute('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
  invoked.length = 0;
});

describe('exporting over a factory sidecar', () => {
  it.each(['C:\\pack\\gear.factory.json', 'C:/pack/X.Factory.JSON', 'C:/pack/gear.factory'])('refuses %s and writes nothing', async (path) => {
    chosen = path;
    await expect(exportFile('json')).rejects.toThrow(/\.factory\.json/i);
    expect(invoked).toEqual([]);
  });

  it('writes the model next to it', async () => {
    chosen = 'C:/pack/gear.json';
    await expect(exportFile('json')).resolves.toBe(true);
    expect(invoked).toEqual(['write_text_file']);
  });
});
