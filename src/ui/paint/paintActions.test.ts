import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectActiveDoc, selectDocState, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { createImagingService } from '../../imaging/service';
import { createTexture, stepLayer } from './paintActions';
import { usePaint } from './paintStore';

const doc = () => selectActiveDoc(useApp.getState());
const state = () => selectDocState(useApp.getState());
const material = () => Object.values(state().materials)[0];

describe('createTexture', () => {
  beforeEach(async () => {
    services.imaging = createImagingService();
    useApp.setState(createAppState(), true);
    usePaint.setState({ slot: 'baseColor', textureSize: 512, activeLayer: {}, heightTexture: {} });
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('material.create', { assignTo: [state().activeId] });
    await execute('material.update', { id: material().id, baseColor: '#808080' });
    await execute('uv.unwrap', { method: 'smart' });
  });

  it('adds the texture and neutralises the material value in ONE undo step of that name', async () => {
    const before = state();
    const past = doc().past.length;
    await execute('document.mark_saved');
    await createTexture();
    expect(material()).toMatchObject({ baseColor: '#ffffff' });
    expect(material().maps.baseColor).toBeDefined();
    expect(doc().past).toHaveLength(past + 1);
    expect(doc().dirty).toBe(true);
    expect(doc().step?.command).toBe('paint.create_texture');
    const after = state();
    await execute('history.undo');
    expect(state()).toBe(before);
    await execute('history.redo');
    expect(state()).toBe(after);
  });

  it('leaves the document as it was when a step fails', async () => {
    const before = doc();
    vi.spyOn(services.imaging!, 'blank').mockRejectedValueOnce(new Error('no memory'));
    await createTexture();
    expect(doc()).toEqual(before);
    expect(doc().state).toBe(before.state);
  });

  it('stays in the document it was started in when the tab changes', async () => {
    const id = doc().id;
    const creating = createTexture();
    const switching = execute('document.new');
    await Promise.all([creating, switching]);
    expect(state().textures).toEqual({});
    const first = useApp.getState().docs[id].state;
    expect(Object.values(first.materials)[0].baseColor).toBe('#ffffff');
    expect(Object.keys(first.textures)).toHaveLength(1);
  });
});

describe('stepLayer', () => {
  beforeEach(() => {
    services.imaging = createImagingService();
    useApp.setState(createAppState(), true);
  });

  it('takes a second step from where the first one left the layer', async () => {
    const { id } = (await execute('paint.create_texture', { name: 'T', width: 16, height: 16 })) as { id: string };
    await execute('paint.add_layer', { textureId: id, name: 'Two' });
    await execute('paint.add_layer', { textureId: id, name: 'Three' });
    const names = () => state().textures[id].layers!.map((l) => l.name);
    const [bottom] = state().textures[id].layers!;
    const before = names();
    // Two key presses before the first move is committed.
    await Promise.all([stepLayer(id, bottom.id, 1), stepLayer(id, bottom.id, 1)]);
    expect(names()).toEqual([before[1], before[2], before[0]]);
    // Past the end nothing happens.
    await stepLayer(id, bottom.id, 1);
    expect(names()).toEqual([before[1], before[2], before[0]]);
  });
});
