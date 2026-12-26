import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState } from '../types';
import { commandsById } from './index';
import { runCommand, type CommandContext } from './registry';

// The boolean engine cannot load. A file of its own, as a loaded engine stays loaded.
vi.mock('manifold-3d', () => ({ default: () => Promise.reject(new Error('no WASM here')) }));

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  return runCommand(commandsById.get(id)!, ctx, params);
}

const state = (): DocState => activeDoc(app).state;

beforeEach(() => {
  app = createAppState();
});

describe('asset.unlink without the boolean engine', () => {
  /** A placed asset with a part per colour, and a wall beside it. */
  async function placed() {
    const ids: string[] = [];
    for (const name of ['A', 'B']) {
      const materialId = (await run('material.create', { name })).id;
      ids.push((await run('scene.add_primitive', { type: 'cube', position: [ids.length * 3, 0, 0], materialId })).id);
    }
    const asset = (await run('asset.define', { fromIds: ids, name: 'Schneider' })).id;
    await run('scene.delete_objects', { ids });
    const cutter = (await run('asset.place', { asset })).id as string;
    const wall = (await run('scene.add_primitive', { type: 'cube', name: 'Wand' })).id as string;
    return { asset, cutter, wall };
  }

  const boolean = (objectId: string, targetId: string, operation = 'difference') => run('modifier.add', { objectId, type: 'boolean', operation, targetId });

  it('splits an asset that no boolean uses', async () => {
    const { cutter } = await placed();
    const result = await run('asset.unlink', { ids: [cutter] });
    expect(result.objects).toHaveLength(2);
    expect(result.warnings).toBeUndefined();
    expect(result.objects.map((id: string) => state().objects[id].asset)).toEqual([undefined, undefined]);
  });

  it('splits an asset that only an intersect uses, and warns', async () => {
    const { cutter, wall } = await placed();
    await boolean(wall, cutter, 'intersect');
    const result = await run('asset.unlink', { ids: [cutter] });
    expect(result.objects).toHaveLength(2);
    expect(result.warnings).toHaveLength(1);
  });

  it('unlinks an asset of one part that a boolean uses, and does not mind booleans on other objects', async () => {
    const { wall } = await placed();
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id;
    const single = (await run('asset.define', { fromIds: [cube], name: 'Eins' })).id;
    const one = (await run('asset.place', { asset: single })).id;
    await boolean(wall, one);
    expect((await run('asset.unlink', { ids: [one] })).objects).toEqual([one]);
  });

  it('does not need the engine for a boolean on an unlinked object that uses an object outside', async () => {
    const { cutter, wall } = await placed();
    await boolean(cutter, wall);
    const result = await run('asset.unlink', { ids: [cutter] });
    expect(result.objects).toHaveLength(2);
    for (const id of result.objects) expect(state().objects[id].modifiers.map((m) => (m.type === 'boolean' ? m.targetId : null))).toEqual([wall]);
  });

  it('fails if a boolean on one unlinked object uses another that would be split', async () => {
    const { cutter } = await placed();
    const cube = (await run('scene.add_primitive', { type: 'cube' })).id;
    const single = (await run('asset.define', { fromIds: [cube], name: 'Eins' })).id;
    const one = (await run('asset.place', { asset: single })).id;
    await boolean(one, cutter);
    const before = state();
    await expect(run('asset.unlink', { ids: [one, cutter] })).rejects.toThrow('no WASM here');
    expect(state()).toBe(before);
  });

  it('fails if a union uses an asset that would be split', async () => {
    const { cutter, wall } = await placed();
    await boolean(wall, cutter, 'union');
    const before = state();
    await expect(run('asset.unlink', { ids: [cutter] })).rejects.toThrow('no WASM here');
    expect(state()).toBe(before);
  });

  it('fails and changes nothing if a boolean uses an asset that would be split', async () => {
    const { cutter, wall } = await placed();
    await boolean(wall, cutter);
    const before = state();
    await expect(run('asset.unlink', { ids: [cutter] })).rejects.toThrow('no WASM here');
    expect(state()).toBe(before);
  });
});
