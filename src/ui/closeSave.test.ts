// "Save and close" of a tab with skipped library painting: the tab stays open and the painting can be written.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  saveActiveDoc: vi.fn(),
  requestCloseDoc: vi.fn(),
  execute: vi.fn(),
}));
vi.mock('./actions', () => ({ saveActiveDoc: mocks.saveActiveDoc, requestCloseDoc: mocks.requestCloseDoc }));
vi.mock('../app/store', () => ({ execute: mocks.execute }));

import { saveAndCloseDoc, writeKeptAndClose } from './closeSave';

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
    const kept = [{ textureId: 't1', name: 'Rock' }];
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
        { textureId: 't1', name: 'Rock' },
        { textureId: 't2', name: 'Rock' },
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
});
