import { beforeEach, describe, expect, it } from 'vitest';
import { execute, selectDocState, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import type { DocState } from '../../core/types';
import { createImagingService } from '../../imaging/service';
import { brushColor, chooseHeightTexture, currentTarget, greyHex, heightTextureOptions, isScalarSlot, setBrushSize, stepBrushSize, usePaint } from './paintStore';

const state = () => selectDocState(useApp.getState());

describe('paint target', () => {
  beforeEach(() => {
    useApp.setState(createAppState(), true);
    usePaint.setState({ slot: 'baseColor', activeLayer: {}, heightTexture: {} });
  });

  it('names what is missing, in the order it has to be fixed', async () => {
    expect(currentTarget().problem).toBe('noObject');
    await execute('scene.add_primitive', { type: 'cube' });
    expect(currentTarget().problem).toBe('noMaterial');
    await execute('material.create', { assignTo: [state().activeId] });
    // Primitives may come with UVs or without; either way the texture is what is missing last.
    if (currentTarget().problem === 'noUvs') await execute('uv.unwrap', { method: 'smart' });
    expect(currentTarget().problem).toBe('noTexture');
    await execute('edit.enter', {});
    expect(currentTarget().problem).toBe('editMode');
  });

  it('paints on the texture of the chosen slot and on its top layer by default', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('material.create', { assignTo: [state().activeId] });
    await execute('uv.unwrap', { method: 'smart' });
    const material = Object.values(state().materials)[0];
    const layers = [
      { id: 'a', name: 'A', visible: true, opacity: 1, blend: 'normal' as const, data: '' },
      { id: 'b', name: 'B', visible: true, opacity: 1, blend: 'normal' as const, data: '' },
    ];
    const texture = { id: 't', name: 'T', mimeType: 'image/png' as const, data: '', width: 4, height: 4, layers };
    useApp.setState((app) => {
      const doc = app.docs[app.activeDocId];
      const next = { ...doc.state, textures: { t: texture }, materials: { [material.id]: { ...material, maps: { roughness: 't' } } } };
      return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: next } } };
    });
    expect(currentTarget().problem).toBe('noTexture');
    usePaint.setState({ slot: 'roughness' });
    expect(currentTarget()).toMatchObject({ problem: null, texture, layer: layers[1] });
    usePaint.setState({ activeLayer: { t: 'a' } });
    expect(currentTarget().layer).toBe(layers[0]);
    // The height texture is not bound to the material; the paint store remembers it.
    usePaint.setState({ slot: 'height' });
    expect(currentTarget().problem).toBe('noTexture');
    usePaint.setState({ heightTexture: { [material.id]: 't' } });
    expect(currentTarget().texture).toBe(texture);
  });
});

describe('brush', () => {
  it('paints greys on scalar slots', () => {
    expect(isScalarSlot('baseColor')).toBe(false);
    expect(isScalarSlot('emissive')).toBe(false);
    expect(isScalarSlot('roughness')).toBe(true);
    expect(isScalarSlot('height')).toBe(true);
    expect(greyHex(0.6)).toBe('#999999');
    usePaint.setState({ slot: 'roughness', value: 0.1, color: '#ff0000' });
    expect(brushColor()).toBe('#1a1a1a');
    usePaint.setState({ slot: 'baseColor' });
    expect(brushColor()).toBe('#ff0000');
  });

  it('steps its size finer when small and keeps it in range', () => {
    setBrushSize(8);
    stepBrushSize(1);
    expect(usePaint.getState().size).toBe(9);
    setBrushSize(100);
    stepBrushSize(-1);
    expect(usePaint.getState().size).toBe(90);
    setBrushSize(5000);
    expect(usePaint.getState().size).toBe(1024);
    setBrushSize(0);
    expect(usePaint.getState().size).toBe(1);
  });
});

describe('height texture', () => {
  beforeEach(() => {
    services.imaging = createImagingService();
    useApp.setState(createAppState(), true);
    usePaint.setState({ slot: 'baseColor', activeLayer: {}, heightTexture: {} });
  });

  it('offers the existing textures for the height channel, whose assignment is not saved', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('material.create', { assignTo: [state().activeId] });
    await execute('uv.unwrap', { method: 'smart' });
    usePaint.setState({ slot: 'height' });
    expect(currentTarget().problem).toBe('noTexture');
    const texture = { id: 'h', name: 'Height', mimeType: 'image/png', data: '', width: 64, height: 64 } as const;
    const huge = { ...texture, id: 'huge', width: 10000 };
    expect(heightTextureOptions({ ...state(), textures: { h: texture, huge } })).toEqual([texture]);
    const app = useApp.getState();
    const doc = app.docs[app.activeDocId];
    useApp.setState({ docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures: { h: texture } } } } });
    chooseHeightTexture(currentTarget().material!.id, 'h');
    expect(currentTarget()).toMatchObject({ problem: null, texture });
  });

  it('offers no texture that a material or an element face already shows', async () => {
    await execute('material.create', {});
    const material = Object.values(state().materials)[0];
    const texture = (id: string) => ({ id, name: id, mimeType: 'image/png', data: '', width: 64, height: 64 }) as const;
    const textures = { colour: texture('colour'), face: texture('face'), free: texture('free') };
    const objects = { cube: { cuboid: { faces: { north: { texture: 'face' }, south: { texture: null } } } } } as unknown as DocState['objects'];
    const used = { ...state(), textures, objects, materials: { [material.id]: { ...material, maps: { baseColor: 'colour' } } } };
    expect(heightTextureOptions(used).map((t) => t.id)).toEqual(['free']);
    // The chosen one stays in the list, to show what is set.
    expect(heightTextureOptions(used, 'colour').map((t) => t.id)).toEqual(['colour', 'free']);
  });

  it('takes the height texture back, so that another can be created', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('material.create', { assignTo: [state().activeId] });
    await execute('uv.unwrap', { method: 'smart' });
    await execute('paint.create_texture', { width: 16, height: 16 });
    usePaint.setState({ slot: 'height' });
    const materialId = currentTarget().material!.id;
    chooseHeightTexture(materialId, Object.keys(state().textures)[0]);
    expect(currentTarget().problem).toBeNull();
    chooseHeightTexture(materialId, '');
    expect(currentTarget().problem).toBe('noTexture');
    expect(usePaint.getState().heightTexture).not.toHaveProperty(materialId);
  });
});
