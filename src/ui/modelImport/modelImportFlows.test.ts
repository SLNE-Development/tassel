import { afterEach, describe, expect, it, vi } from 'vitest';
import { useApp } from '../../app/store';
import { toastManager } from '../toast';
import { openDroppedFiles } from './modelImportFlows';

describe('dropped files', () => {
  afterEach(() => vi.restoreAllMocks());

  it('refuses the .factory.json of a factory model instead of opening an empty model', async () => {
    const add = vi.spyOn(toastManager, 'add');
    const before = Object.keys(useApp.getState().docs);
    await openDroppedFiles([new File(['{}'], 'gear.factory.json')]);
    expect(Object.keys(useApp.getState().docs)).toEqual(before);
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', description: '"gear.factory.json" is the machine data of a factory model, which Tessel no longer supports. Open the model "gear.json" instead.' }),
    );
  });

  it('says why an item definition cannot be opened instead of opening an empty model', async () => {
    const add = vi.spyOn(toastManager, 'add');
    const before = Object.keys(useApp.getState().docs);
    await openDroppedFiles([new File(['{"model":{"type":"minecraft:model","model":"item/gear"}}'], 'gear.json')]);
    expect(Object.keys(useApp.getState().docs)).toEqual(before);
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', description: 'This file is a Minecraft item definition, which Tessel does not support. Open the model it names (in assets/<namespace>/models) instead.' }),
    );
  });

  it('opens the model itself as a plain Java model', async () => {
    const before = Object.keys(useApp.getState().docs).length;
    await openDroppedFiles([new File(['{"elements":[]}'], 'gear.json')]);
    const app = useApp.getState();
    expect(Object.keys(app.docs)).toHaveLength(before + 1);
    expect(app.docs[app.activeDocId].state.format).toBe('minecraft_java');
  });
});
