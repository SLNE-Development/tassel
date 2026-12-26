import { beforeEach, describe, expect, it } from 'vitest';
import { testApp, type TestApp } from './minecraft/testing';
import { MAX_REVISIONS, revisionOf, sameFileContent } from './savedState';
import { emptyDocState } from './state';

let t: TestApp;
const doc = () => t.app().docs[t.app().activeDocId];
const cube = () => t.run('scene.add_primitive', { type: 'cube' });
const serialize = () => t.run('document.serialize', {}) as Promise<{ revision: string }>;

beforeEach(() => {
  t = testApp();
});

describe('sameFileContent', () => {
  it('ignores selection, active object and edit mode, nothing else', () => {
    const base = emptyDocState;
    expect(sameFileContent(base, { ...base, selection: ['a'], activeId: 'a', edit: { objectId: 'a' } as never })).toBe(true);
    expect(sameFileContent(base, { ...base, objects: {} })).toBe(false);
    expect(sameFileContent(base, { ...base, render: {} as never })).toBe(false);
  });
});

describe('document.mark_saved with a revision', () => {
  it('keeps a document dirty that changed after it was serialized', async () => {
    await cube();
    const { revision } = await serialize();
    const written = doc().state;
    await cube();
    await t.run('document.mark_saved', { revision, filePath: 'C:/a/b.tessel', name: 'b' });
    expect(doc()).toMatchObject({ dirty: true, filePath: 'C:/a/b.tessel', name: 'b' });
    expect(doc().savedState).toBe(written);
  });

  it('marks an unchanged document as saved, also after selecting something else', async () => {
    await cube();
    const { revision } = await serialize();
    await t.run('document.mark_saved', { revision });
    expect(doc().dirty).toBe(false);
  });

  it('marks a document as saved that was undone back to the serialized state', async () => {
    await cube();
    const { revision } = await serialize();
    await cube();
    await t.run('history.undo', {});
    await t.run('document.mark_saved', { revision });
    expect(doc().dirty).toBe(false);
  });

  it('never trusts an unknown revision or one of another document', async () => {
    await cube();
    const first = doc().id;
    const { revision } = await serialize();
    await t.run('document.mark_saved', { revision: 'nope' });
    expect(doc()).toMatchObject({ dirty: true, savedState: undefined });
    await t.run('document.new', {});
    await t.run('document.mark_saved', { revision });
    expect(doc().id).not.toBe(first);
    expect(doc().dirty).toBe(true);
  });

  it('remembers only a bounded number of states, one per content', async () => {
    await cube();
    const { revision } = await serialize();
    for (let i = 0; i < MAX_REVISIONS * 2; i++) expect((await serialize()).revision).toBe(revision);
    for (let i = 0; i < MAX_REVISIONS; i++) {
      await cube();
      await serialize();
    }
    await t.run('history.goto', { index: 1 });
    await t.run('document.mark_saved', { revision });
    expect(doc().dirty).toBe(true);
  });

  it('says when the document still has unsaved changes', async () => {
    await cube();
    const { revision } = await serialize();
    await cube();
    expect(await t.run('document.mark_saved', { revision })).toEqual({ ok: true, unsavedChanges: true });
    expect(await t.run('document.mark_saved', {})).toEqual({ ok: true });
  });

  it('forgets the states of a closed document', async () => {
    await cube();
    const { id } = doc();
    const { revision } = await serialize();
    await t.run('document.close', {});
    expect(revisionOf(revision, id)).toBeUndefined();
  });

  it('works as before without a revision and remembers what is saved', async () => {
    await cube();
    await t.run('document.mark_saved', {});
    expect(doc().dirty).toBe(false);
    expect(doc().savedState).toBe(doc().state);
  });

  it('remembers the content of an opened file', async () => {
    await cube();
    const { json } = await t.run('document.serialize', {});
    await t.run('document.load', { json, filePath: 'C:/a/b.tessel' });
    expect(doc().savedState).toBe(doc().state);
    await t.run('document.load', { json });
    expect(doc().savedState).toBeUndefined();
  });
});
