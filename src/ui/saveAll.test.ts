import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../app/store';
import { createAppState } from '../core/state';
import { saveAllDocuments } from './saveAll';

const save = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock('./actions', () => ({ saveActiveDoc: save }));

const app = () => useApp.getState();
const saved: string[] = [];

const setDoc = (id: string, changes: { dirty?: boolean; name?: string }) => useApp.setState((s) => ({ docs: { ...s.docs, [id]: { ...s.docs[id], ...changes } } }));
const rename = (id: string, name: string) => setDoc(id, { name });
/** What a successful save does: the active document is written and no longer unsaved. */
const saveIt = () => {
  saved.push(app().activeDocId);
  setDoc(app().activeDocId, { dirty: false });
  return true;
};

/** Three documents, the first and the third unsaved; the second one is shown. */
async function documents() {
  useApp.setState(createAppState(), true);
  const a = app().activeDocId;
  await execute('document.new', {});
  const b = app().activeDocId;
  await execute('document.new', {});
  const c = app().activeDocId;
  useApp.setState((s) => ({ docs: { ...s.docs, [a]: { ...s.docs[a], dirty: true }, [c]: { ...s.docs[c], dirty: true } } }));
  await execute('document.switch', { id: b });
  return { a, b, c };
}

beforeEach(() => {
  saved.length = 0;
  save.mockReset().mockImplementation(async () => saveIt());
});

describe('saveAllDocuments', () => {
  it('saves every unsaved document and returns to the one shown', async () => {
    const { a, b, c } = await documents();
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'saved' });
    expect(saved).toEqual([a, c]);
    expect(app().activeDocId).toBe(b);
  });

  it('stops at a declined dialog and returns', async () => {
    const { b } = await documents();
    save.mockReset().mockResolvedValue(false);
    await expect(saveAllDocuments()).resolves.toMatchObject({ status: 'cancelled', failed: [] });
    expect(save).toHaveBeenCalledTimes(1);
    expect(app().activeDocId).toBe(b);
  });

  it('saves the others when one fails, and names the failed one', async () => {
    const { a, b, c } = await documents();
    rename(a, 'Broken');
    save.mockImplementation(async () => {
      if (app().activeDocId === a) throw new Error('disk full');
      return saveIt();
    });
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'incomplete', failed: [{ name: 'Broken', message: 'disk full' }], unsaved: [], textures: [] });
    expect(saved).toEqual([c]);
    expect(app().activeDocId).toBe(b);
  });

  it('lists the copies of documents that have the same name separately', async () => {
    const { a, c } = await documents();
    rename(a, 'Chair');
    rename(c, 'Chair');
    save.mockImplementation(async (_saveAs?: boolean, _notWritten?: unknown, onSavedAsCopy?: (path: string) => void) => {
      onSavedAsCopy?.(`C:/x/${app().activeDocId}.tessel`);
      return saveIt();
    });
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'saved', copies: [`Chair (${a}.tessel)`, `Chair (${c}.tessel)`] });
  });

  it('saves once more what is still unsaved after a save', async () => {
    const { a, c } = await documents();
    // Changed while the file was written: saved, but still unsaved.
    save.mockImplementationOnce(async () => (saved.push(app().activeDocId), true));
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'saved' });
    expect(saved).toEqual([a, a, c]);
  });

  it('does not report saved when a document stays unsaved', async () => {
    const { a, c } = await documents();
    rename(c, 'Textured');
    save.mockImplementation(async () => {
      // A texture whose library file has newer pixels keeps the document unsaved.
      if (app().activeDocId === c) return (saved.push(c), true);
      return saveIt();
    });
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'incomplete', failed: [], unsaved: ['Textured'], textures: [] });
    expect(saved).toEqual([a, c, c]);
  });

  it('does not report saved when a library texture was not written, although the document is saved', async () => {
    const { a, c } = await documents();
    save.mockImplementation(async (_saveAs?: boolean, onNotWritten?: (textures: string[]) => void) => {
      if (app().activeDocId === c) onNotWritten?.(['Rock', 'Moss']);
      return saveIt();
    });
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'incomplete', failed: [], unsaved: [], textures: ['Rock', 'Moss'] });
    expect(saved).toEqual([a, c]);
  });

  it('saves the others when a document is closed while it is saved', async () => {
    const { a, c } = await documents();
    rename(a, 'Gone');
    save.mockImplementation(async () => {
      if (app().activeDocId !== a) return saveIt();
      await execute('document.close', { id: a });
      throw new Error('closed');
    });
    await expect(saveAllDocuments()).resolves.toMatchObject({ status: 'incomplete', failed: [{ name: 'Gone', message: 'closed' }] });
    expect(saved).toEqual([c]);
  });

  it('opens no further save dialog once told to stop', async () => {
    const { a, b, c } = await documents();
    rename(c, 'Later');
    let stopped = false;
    save.mockImplementation(async () => {
      stopped = true;
      return saveIt();
    });
    await expect(saveAllDocuments(() => stopped)).resolves.toMatchObject({ status: 'cancelled', unsaved: ['Later'] });
    expect(saved).toEqual([a]);
    expect(app().activeDocId).toBe(b);
  });
});
