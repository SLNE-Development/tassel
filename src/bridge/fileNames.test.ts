import { describe, expect, it } from 'vitest';
import { safeFileName, suggestedFileName } from './fileNames';

describe('file names suggested from document content', () => {
  it('are one plain component: no separators, drive prefix or control characters', () => {
    for (const name of [String.raw`\\evil\share\x`, '//evil/share/x', String.raw`\??\C:\x`, 'C:x', '..', '.', String.raw`..\..\x`, 'a\0b\nc', ' .. ']) {
      const safe = safeFileName(name);
      expect(safe, JSON.stringify(name)).not.toMatch(/[\\/:\x00-\x1f]/);
      expect(safe, JSON.stringify(name)).not.toMatch(/^[. ]*$/);
    }
  });

  it('are the last part of a name with folders', () => {
    for (const name of ['block/stone', String.raw`block\stone`, String.raw`\\server\share\stone`, String.raw`C:\packs/stone`]) {
      expect(suggestedFileName(name, 'png'), name).toBe('stone.png');
    }
    expect(suggestedFileName('block/', 'png')).toBe(suggestedFileName('', 'png'));
    expect(suggestedFileName('a/C:x', 'png')).toBe('C_x.png');
  });

  it('are not a device name and have no trailing dot or space', () => {
    expect(safeFileName('block/con')).toBe('_con');
    expect(safeFileName('NUL.txt')).toBe('_NUL.txt');
    expect(safeFileName('lpt1')).toBe('_lpt1');
    expect(safeFileName('console')).toBe('console');
    expect(safeFileName('stone. .')).toBe('stone');
  });

  it('keep an ordinary name', () => {
    expect(suggestedFileName('Stadt 2.1', 'png')).toBe('Stadt 2.1.png');
  });
});
