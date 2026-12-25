import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectDocState, services, useApp } from '../app/store';
import { createAppState } from '../core/state';
import { createImagingService } from '../imaging/service';
import { loadImageIntoSlot } from './textureFiles';

const state = () => selectDocState(useApp.getState());

describe('loadImageIntoSlot', () => {
  let decoded: () => void;

  beforeEach(async () => {
    useApp.setState(createAppState(), true);
    services.imaging = createImagingService();
    const png = await services.imaging.blank(16, 16, '#ffffff');
    // The browser's decoder and reader, the first one held until the test lets it finish.
    vi.stubGlobal('createImageBitmap', () => new Promise((resolve) => (decoded = () => resolve({ width: 16, height: 16, close() {} }))));
    vi.stubGlobal(
      'FileReader',
      class {
        result = `data:image/png;base64,${png}`;
        onload = () => {};
        readAsDataURL() {
          queueMicrotask(() => this.onload());
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('puts the image into the material of the document it was started in, whatever tab is visible by then', async () => {
    const { id: materialId } = (await execute('material.create', {})) as { id: string };
    await execute('material.update', { id: materialId, emissive: '#000000' });
    const first = useApp.getState().activeDocId;
    const loading = loadImageIntoSlot(new File(['x'], 'glow.png', { type: 'image/png' }), materialId, 'emissive');
    await execute('document.new');
    decoded();
    await loading;

    expect(state().textures).toEqual({});
    const target = useApp.getState().docs[first].state;
    const [texture] = Object.values(target.textures);
    expect(target.materials[materialId]).toMatchObject({ emissive: '#ffffff', maps: { emissive: texture.id } });
  });
});
