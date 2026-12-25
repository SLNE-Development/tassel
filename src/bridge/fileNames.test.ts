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

  it('keep an ordinary name', () => {
    expect(suggestedFileName('Stadt 2.1', 'png')).toBe('Stadt 2.1.png');
  });
});
