import { afterEach, describe, expect, it, vi } from 'vitest';
import { newId } from './state';

describe('newId', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws again when the id would be digits only', () => {
    vi.spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce('12345678-0000-4000-8000-000000000000')
      .mockReturnValueOnce('9abcdef0-0000-4000-8000-000000000000');

    const id = newId();

    expect(id).toBe('9abcdef0');
    expect(id).toMatch(/^[0-9a-f]{8}$/);
  });
});
