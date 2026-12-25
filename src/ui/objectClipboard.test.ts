// Ctrl+C / Ctrl+V as the editor runs them (#202).
import { describe, expect, it } from 'vitest';
import { execute, selectDocState, useApp } from '../app/store';
import { activeDoc } from '../core/state';
import { copySelection, installShellWatch, pasteClipboard } from './shellState';

const state = () => selectDocState(useApp.getState());

describe('object clipboard', () => {
  it('pastes what was copied after the originals and their document are gone', async () => {
    installShellWatch();
    const source = activeDoc(useApp.getState()).id;
    const cube = ((await execute('scene.add_primitive', { type: 'cube', name: 'Box' })) as { id: string }).id;
    copySelection();
    await execute('scene.delete_objects', { ids: [cube] });
    await pasteClipboard();
    expect(state().order.map((id) => state().objects[id].name)).toEqual(['Box']);

    await execute('document.new', {});
    await execute('document.close', { id: source });
    await pasteClipboard();
    expect(state().order.map((id) => state().objects[id].name)).toEqual(['Box']);
  });
});
