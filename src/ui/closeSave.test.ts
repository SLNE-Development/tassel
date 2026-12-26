// "Save and close" of a tab with skipped library painting: the tab stays open and the painting can be written.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  saveActiveDoc: vi.fn(),
  requestCloseDoc: vi.fn(),
  execute: vi.fn(),
}));
vi.mock('./actions', () => ({ saveActiveDoc: mocks.saveActiveDoc, requestCloseDoc: mocks.requestCloseDoc }));
vi.mock('../app/store', () => ({ execute: mocks.execute }));

import { saveAndCloseDoc, writableKept, writeKeptAndClose } from './closeSave';

beforeEach(() => {
  mocks.saveActiveDoc.mockReset().mockResolvedValue(true);
  mocks.requestCloseDoc.mockReset();
  mocks.execute.mockReset().mockResolvedValue({});
});

describe('saveAndCloseDoc', () => {
  it('closes the tab after a clean save', async () => {
    await expect(saveAndCloseDoc('d1')).resolves.toEqual([]);
    expect(mocks.execute).toHaveBeenCalledWith('document.switch', { id: 'd1' });
    expect(mocks.requestCloseDoc).toHaveBeenCalledWith('d1', true);
  });

  it('names the textures and does not close or ask the generic question when painting was skipped', async () => {
    const kept = [{ textureId: 't1', name: 'Rock', code: 'differs' as const }];
    mocks.saveActiveDoc.mockImplementation(async (_saveAs, _notWritten, _copy, onKept?: (textures: typeof kept) => void) => (onKept?.(kept), true));
    await expect(saveAndCloseDoc('d1')).resolves.toEqual(kept);
    expect(mocks.requestCloseDoc).not.toHaveBeenCalled();
  });

  it('does not close a tab whose save was cancelled', async () => {
    mocks.saveActiveDoc.mockResolvedValue(false);
    await expect(saveAndCloseDoc('d1')).resolves.toEqual([]);
    expect(mocks.requestCloseDoc).not.toHaveBeenCalled();
  });
});

describe('writeKeptAndClose', () => {
  it('writes each texture to its library file, then saves and closes', async () => {
    // Written by id: two textures may share a name, and a rename while the dialog is open must not change the target.
    await expect(
      writeKeptAndClose('d1', [
        { textureId: 't1', name: 'Rock', code: 'differs' },
        { textureId: 't2', name: 'Rock', code: 'refused' },
      ]),
    ).resolves.toEqual([]);
    const calls = mocks.execute.mock.calls.map(([command, params]) => `${command} ${JSON.stringify(params)}`);
    expect(calls).toEqual([
      'document.switch {"id":"d1"}',
      'library.save_texture {"id":"t1"}',
      'library.save_texture {"id":"t2"}',
      'document.switch {"id":"d1"}',
    ]);
    expect(mocks.requestCloseDoc).toHaveBeenCalledWith('d1', true);
  });

  it('does not write a texture whose library source is unavailable (that would put it into the project)', async () => {
    mocks.saveActiveDoc.mockResolvedValueOnce(true);
    await writeKeptAndClose('d1', [
      { textureId: 't1', name: 'Rock', code: 'sourceUnavailable' },
      { textureId: 't2', name: 'Dirt', code: 'sameFile' },
      { textureId: 't3', name: 'Sand', code: 'differs' },
    ]);
    const writes = mocks.execute.mock.calls.filter(([command]) => command === 'library.save_texture').map(([, params]) => params);
    expect(writes).toEqual([{ id: 't2' }, { id: 't3' }]);
  });
});

describe('writableKept', () => {
  it('is empty when every kept texture waits for its library source: no write button then', () => {
    expect(writableKept([{ textureId: 't1', name: 'Rock', code: 'sourceUnavailable' }])).toEqual([]);
  });

  it('leaves the textures that "Write to the library file" may write', () => {
    const kept = [
      { textureId: 't1', name: 'Rock', code: 'sourceUnavailable' as const },
      { textureId: 't2', name: 'Dirt', code: 'refused' as const },
    ];
    expect(writableKept(kept)).toEqual([kept[1]]);
  });
});
