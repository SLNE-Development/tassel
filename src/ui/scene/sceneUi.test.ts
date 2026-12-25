// "Asset from File…" with a file on a network share: the pick is what lets the backend read it (#339).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { serializeProject } from '../../core/project';
import { createDoc, emptyDocState } from '../../core/state';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const path = String.raw`\\nas\models\chair.tessel`;
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));
const picked = vi.hoisted(() => ({ path: '' }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => picked.path }));

let store: typeof import('../../app/store');
let sceneUi: typeof import('./sceneUi');
const read = vi.fn(async (_path: string) => file);

const mesh = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0], faces: [[0, 1, 2]] };
const chair = { id: 'o', name: 'chair', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh, modifiers: [], smooth: false, groupId: null, materialId: null };
const file = serializeProject(createDoc('chair', { ...emptyDocState, objects: { o: chair as never }, order: ['o'] }));

beforeAll(async () => {
  store = await import('../../app/store');
  sceneUi = await import('./sceneUi');
  store.services.assetFiles = { read };
  picked.path = path;
}, 60_000);

const assets = () => Object.values(store.selectDocState(store.useApp.getState()).assets ?? {});

describe('defineAssetFromFile', () => {
  it('defines an asset from the picked file', async () => {
    await sceneUi.defineAssetFromFile();
    expect(read).toHaveBeenCalledWith(path);
    expect(assets().map((a) => a.path)).toEqual([path]);
  });

  it('reads a linked file again when it is chosen again', async () => {
    read.mockClear();
    const before = assets()[0];
    await sceneUi.defineAssetFromFile();
    expect(read).toHaveBeenCalledWith(path);
    expect(assets()).toHaveLength(1);
    expect(assets()[0].revision).toBeGreaterThan(before.revision);
    expect(sceneUi.useSceneUi.getState().browserAsset).toBe(before.id);
  });

  it('knows a Windows path again in another spelling, and reads the stored one', async () => {
    read.mockClear();
    picked.path = '//NAS/Models/Chair.tessel';
    await sceneUi.defineAssetFromFile();
    expect(read).toHaveBeenCalledWith(path);
    expect(assets()).toHaveLength(1);
  });

  it('tells paths apart by case where the file system does', async () => {
    for (picked.path of ['/home/me/chair.tessel', '/home/me/Chair.tessel']) await sceneUi.defineAssetFromFile();
    expect(assets()).toHaveLength(3);
  });
});
