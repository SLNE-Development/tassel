import { afterEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../../app/store';
import { toastManager } from '../toast';
import { answerParentPrompt, askParent, rememberParentMode, useModelImport } from './modelImportFlows';

/** A model that inherits elements, shown read-only, in a new tab; returns the tab's id. */
async function openChild(name: string): Promise<string> {
  const { id } = (await execute('document.import_java', { json: '{"parent":"block/base"}', name, parent: 'reference' })) as { id: string };
  const inherited = { chain: ['block/base'], elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: {} }], textures: {}, display: {}, missing: [] };
  useApp.setState((app) => ({ docs: { ...app.docs, [id]: { ...app.docs[id], state: { ...app.docs[id].state, java: { ...app.docs[id].state.java!, inherited: inherited as never } } } } }));
  return id;
}

const shown = (id: string) => !!useApp.getState().docs[id].state.java?.inherited;
const ask = (docId: string) => useModelImport.setState({ parentPrompt: { docId, parent: 'block/base' } });

describe('the parent question', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useModelImport.setState({ parentPrompt: null, parentQueue: [] });
    rememberParentMode(null);
  });

  it('acts on the document it was asked about, not on the active one', async () => {
    const a = await openChild('a');
    const b = await openChild('b');
    ask(a);
    await answerParentPrompt('reference', false);
    expect(shown(a)).toBe(false);
    expect(shown(b)).toBe(true);
    expect(useApp.getState().activeDocId).toBe(b);
    expect(useModelImport.getState().parentPrompt).toBeNull();
  });

  it('merges into the document it was asked about', async () => {
    const a = await openChild('a');
    const b = await openChild('b');
    ask(a);
    await answerParentPrompt('merge', false);
    expect(useApp.getState().docs[a].state.order).toHaveLength(1);
    expect(useApp.getState().docs[b].state.order).toHaveLength(0);
    expect(useApp.getState().activeDocId).toBe(b);
  });

  it('acts on its document while a document of another format is the visible one', async () => {
    const a = await openChild('a');
    const { id: free } = (await execute('document.new', { format: 'free' })) as { id: string };
    ask(a);
    const add = vi.spyOn(toastManager, 'add');
    await answerParentPrompt('reference', false);
    expect(add).not.toHaveBeenCalled();
    expect(shown(a)).toBe(false);
    expect(useApp.getState().activeDocId).toBe(free);
  });

  it('stays quiet when its document is closed before the answer gets its turn', async () => {
    const a = await openChild('a');
    ask(a);
    const add = vi.spyOn(toastManager, 'add');
    // Something is running, so the close and then the answer wait for it.
    const busy = execute('document.import_java', { json: '{"parent":"block/base"}', name: 'busy', parent: 'show' });
    const close = execute('document.close', { id: a });
    const answer = answerParentPrompt('merge', false);
    await Promise.all([busy, close, answer]);
    expect(add).not.toHaveBeenCalled();
  });

  it('goes away without an error when its document is closed', async () => {
    const a = await openChild('a');
    const b = await openChild('b');
    ask(a);
    const prompt = useModelImport.getState().parentPrompt!;
    const add = vi.spyOn(toastManager, 'add');
    await execute('document.close', { id: a });
    expect(useModelImport.getState().parentPrompt).toBeNull();
    // A click that was already on its way.
    await answerParentPrompt('reference', false, prompt);
    expect(add).not.toHaveBeenCalled();
    expect(shown(b)).toBe(true);
  });

  it('does not ask about a document that is already closed', async () => {
    const a = await openChild('a');
    await execute('document.close', { id: a });
    askParent(a, 'block/base');
    expect(useModelImport.getState().parentPrompt).toBeNull();
  });

  it('names the model in the messages about a merge, which may be in a background tab', async () => {
    const a = await openChild('first');
    await openChild('second');
    const add = vi.spyOn(toastManager, 'add');
    ask(a);
    await answerParentPrompt('merge', false);
    expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'success', description: 'first' }));
    // A model without a parent: the merge fails.
    const { id } = (await execute('document.import_java', { json: '{"elements":[]}', name: 'orphan' })) as { id: string };
    ask(id);
    await answerParentPrompt('merge', false);
    expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error', description: 'orphan: The model has no parent' }));
  });

  it('keeps the open question when another one comes, and asks that one next', async () => {
    const a = await openChild('a');
    const b = await openChild('b');
    askParent(a, 'block/base');
    askParent(b, 'block/base');
    expect(useModelImport.getState().parentPrompt?.docId).toBe(a);
    await answerParentPrompt('reference', false);
    expect([shown(a), shown(b)]).toEqual([false, true]);
    expect(useModelImport.getState().parentPrompt?.docId).toBe(b);
    await answerParentPrompt('reference', false);
    expect(shown(b)).toBe(false);
    expect(useModelImport.getState().parentPrompt).toBeNull();
  });

  it('ignores an answer to a question that is no longer the open one', async () => {
    const a = await openChild('a');
    const b = await openChild('b');
    askParent(a, 'block/base');
    askParent(b, 'block/base');
    const prompt = useModelImport.getState().parentPrompt!;
    await answerParentPrompt('show', false, prompt);
    await answerParentPrompt('reference', false, prompt);
    expect(shown(b)).toBe(true);
    expect(useModelImport.getState().parentPrompt?.docId).toBe(b);
  });

  it('answers the waiting questions too with "do not ask again"', async () => {
    const a = await openChild('a');
    const b = await openChild('b');
    askParent(a, 'block/base');
    askParent(b, 'block/base');
    await answerParentPrompt('reference', true);
    expect([shown(a), shown(b)]).toEqual([false, false]);
    expect(useModelImport.getState().parentPrompt).toBeNull();
  });
});
