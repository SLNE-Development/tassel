import { describe, expect, it, vi } from 'vitest';
import { Group } from 'three/webgpu';
import type { Preferences } from '../../core/preferences';
import type { Stage } from '../docScene';

/** Builds that have started and wait to be finished by hand. */
const builds: { resolve(built: { group: Group; materials: never[]; dispose(): void }): void }[] = [];

vi.mock('../../mcassets', () => ({
  getMinecraftAssets: () => null,
  onMinecraftAssetsChange: () => () => {},
  readSkinFile: async () => null,
}));
vi.mock('./backdrop', () => ({
  checkerBackground: () => ({ node: {}, set() {} }),
  skyTexture: () => ({ dispose() {} }),
}));
vi.mock('./terrain', () => ({
  BlockKit: class {
    dispose() {}
  },
  buildTerrain: () => new Promise((resolve) => builds.push({ resolve: resolve as never })),
  lightBlocks: () => {},
}));

const { PreviewController } = await import('./controller');

function stage(): Stage {
  return { scene: new Group(), lightRig: { children: [{}, {}] } } as unknown as Stage;
}

const options = (previewScene: string) =>
  ({
    previewScene,
    previewBackground: 'checkerboard',
    previewBackgroundColor: '#000000',
    previewGround: false,
    previewPixelGrid: false,
    previewPlayer: false,
    previewCraftingTable: false,
    previewSkin: '',
  }) as unknown as Preferences;

const finish = async (index: number) => {
  builds[index].resolve({ group: new Group(), materials: [], dispose() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('preview controller terrain', () => {
  it('drops a terrain that was still loading when a scene without terrain is picked', async () => {
    builds.length = 0;
    const controller = new PreviewController(stage(), () => {});
    controller.setOptions(options('plains'));
    expect(builds).toHaveLength(1);
    controller.setOptions(options('none'));
    await finish(0);
    const group = (controller as unknown as { terrainGroup: Group }).terrainGroup;
    expect(group.children).toHaveLength(0);
  });

  it('still shows a terrain that finishes loading for the scene in use', async () => {
    builds.length = 0;
    const controller = new PreviewController(stage(), () => {});
    controller.setOptions(options('plains'));
    await finish(0);
    expect((controller as unknown as { terrainGroup: Group }).terrainGroup.children).toHaveLength(1);
  });
});
