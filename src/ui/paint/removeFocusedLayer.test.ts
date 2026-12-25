import { describe, expect, it, vi } from 'vitest';

describe('deleting the focused paint layer', () => {
  it('deletes that layer, keeps the active one and the object', async () => {
    const { execute, useApp, selectDocState, services } = await import('../../app/store');
    services.imaging = (await import('../../imaging/service')).createImagingService();
    const { canRemoveLayer, removeFocusedLayer, selectLayer } = await import('./paintActions');
    const { usePaint, currentTarget } = await import('./paintStore');
    const { id: objectId } = (await execute('scene.add_primitive', { type: 'cube' })) as { id: string };
    const { id: materialId } = (await execute('material.create', { name: 'm', assignTo: [objectId] })) as { id: string };
    const { id: textureId, layerId: bottom } = (await execute('paint.create_texture', { name: 't', width: 16, height: 16, materialId, slot: 'baseColor' })) as { id: string; layerId: string };
    const { layerId: middle } = (await execute('paint.add_layer', { textureId })) as { layerId: string };
    const { layerId: top } = (await execute('paint.add_layer', { textureId })) as { layerId: string };
    await execute('uv.unwrap', { objectId, method: 'smart' });
    await execute('scene.select', { ids: [objectId] });
    useApp.setState({ workspace: 'paint' });
    usePaint.setState({ slot: 'baseColor' });
    selectLayer(textureId, middle);
    expect(currentTarget().problem).toBeFalsy();

    const layers = () => selectDocState(useApp.getState()).textures[textureId].layers!.map((l) => l.id);
    expect(canRemoveLayer(2)).toBe(true);
    expect(canRemoveLayer(1)).toBe(false);
    removeFocusedLayer(textureId, bottom);
    // Until the row is gone, another press must not move the focus onto it.
    expect(canRemoveLayer(2)).toBe(false);
    await vi.waitFor(() => expect(layers()).toEqual([middle, top]));
    // The layer that was painted on stays the one painted on.
    expect(currentTarget().layer?.id).toBe(middle);
    expect(selectDocState(useApp.getState()).objects[objectId]).toBeDefined();
    await vi.waitFor(() => expect(canRemoveLayer(2)).toBe(true));
  }, 120_000);
});
