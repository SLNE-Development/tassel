import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../app/store';
import { createAppState } from '../core/state';
import { saveAllDocuments } from './saveAll';

const save = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock('./actions', () => ({ saveActiveDoc: save }));

const app = () => useApp.getState();
const saved: string[] = [];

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
  save.mockReset().mockImplementation(async () => (saved.push(app().activeDocId), true));
});

describe('saveAllDocuments', () => {
  it('saves every unsaved document and returns to the one shown', async () => {
    const { a, b, c } = await documents();
    await expect(saveAllDocuments()).resolves.toBe('saved');
    expect(saved).toEqual([a, c]);
    expect(app().activeDocId).toBe(b);
  });

  it('stops at a declined dialog and returns', async () => {
    const { b } = await documents();
    save.mockResolvedValue(false);
    await expect(saveAllDocuments()).resolves.toBe('cancelled');
    expect(save).toHaveBeenCalledTimes(1);
    expect(app().activeDocId).toBe(b);
  });

  it('passes a failed write on and returns', async () => {
    const { b } = await documents();
    save.mockRejectedValue(new Error('disk full'));
    await expect(saveAllDocuments()).rejects.toThrow('disk full');
    expect(app().activeDocId).toBe(b);
  });
});
