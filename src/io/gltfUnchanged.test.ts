// Documents without an animation are written byte for byte as before the animation export existed. The hashes were
// taken from the writer of that time (the commit this export was built on), for glTF text with everything embedded.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { commandsById } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { activeDoc, createAppState } from '../core/state';
import type { AppState, Transform, Vec3 } from '../core/types';
import { createExporter, createImporter } from './index';

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: createExporter(), importer: createImporter() },
};
const run = async (id: string, params?: unknown): Promise<any> => runCommand(commandsById.get(id)!, ctx, params);
const t = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform => ({ position, rotation, scale });
const cube = async (name: string, transform: Partial<Transform> = {}): Promise<string> => (await run('scene.add_primitive', { type: 'cube', name, ...transform })).id;
const hash = async (format: 'gltf' | 'glb' = 'gltf') => {
  const result = await run('export.file', { format });
  return createHash('sha256').update(result.text ?? result.base64).digest('hex').slice(0, 16);
};

beforeEach(() => {
  app = createAppState();
});

/** The hashes of the writer before the animation export: [plain groups, parents and empties, assets and sets]. */
const BEFORE = ['8bbcbef55134c162', '08a9edc0e2012ed9', 'bded21a430ef8a11'];

describe('files without an animation', () => {
  it('writes groups and plain objects as before', async () => {
    const [a, b] = [await cube('Rib -1.2 +1', t([1, 2, 3], [0, 90, 0], [1, -2, 1])), await cube('Scene')];
    await run('group.create', { ids: [a], name: '1. Halle' });
    await run('material.create', { name: 'Holz', assignTo: [b] });
    expect(await hash()).toBe(BEFORE[0]);
  });

  it('writes parents, stretched parents and empties as before', async () => {
    const box = await cube('Kasten', t([1, 0, 0], [0, 0, 30], [3, 1, -2]));
    const wheel = await cube('Rad', t([3, 1, 0], [0, 25, 70]));
    const handle = (await run('scene.add_empty', { name: 'Griff', position: [0, 4, 0] })).id;
    await run('scene.set_parent', { ids: [wheel], parentObjectId: box });
    await run('scene.set_parent', { ids: [handle], parentObjectId: wheel });
    await cube('Allein', t([0, 0, 5]));
    expect(await hash()).toBe(BEFORE[1]);
  });

  it('writes assets with several parts and instance sets as before', async () => {
    const [seat, leg] = [await cube('Sitz'), await cube('Bein', t([0, 1, 0]))];
    await run('asset.define', { name: 'Stuhl', fromIds: [seat, leg] });
    await run('scene.delete_objects', { ids: [seat, leg] });
    const placed = (await run('asset.place', { asset: 'Stuhl', name: 'S1', position: [3, 0, 0], scale: [1, 2, 1] })).id;
    const { id: set } = await run('instances.add', { asset: 'Stuhl', name: 'Reihe', items: [{ position: [5, 0, 0] }, { position: [7, 0, 0], rotation: [0, 45, 10] }] });
    await run('scene.set_parent', { ids: [set], parentObjectId: placed });
    expect(await hash()).toBe(BEFORE[2]);
    expect(await hash('glb')).toHaveLength(16);
    expect(activeDoc(app).state.animation).toBeUndefined();
  });
});
