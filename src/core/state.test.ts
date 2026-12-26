import { describe, expect, it } from 'vitest';
import { createIdSource, newId } from './state';

/** A random source that always says the same. */
const fixed = (hex: string) => () => `${hex.slice(0, 8)}-${hex.slice(8)}-4000-8000-000000000000`;

describe('newId', () => {
  it('is 12 hex characters and not repeated', () => {
    const ids = Array.from({ length: 200_000 }, newId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[0-9a-f]{12}$/.test(id) && !/^\d+$/.test(id))).toBe(true);
  });

  it('does not repeat although the random source does', () => {
    const source = createIdSource(fixed('abcdef012345'));
    expect([source.next(), source.next(), source.next()]).toEqual(['abcdef012345', 'abcdef012346', 'abcdef012347']);
  });

  it('is never digits only', () => {
    expect(createIdSource(fixed('000000000000')).next()).toBe('00000000000a');
  });

  it('wraps around at the end of the id space', () => {
    const source = createIdSource(fixed('ffffffffffff'));
    expect([source.next(), source.next()]).toEqual(['ffffffffffff', '00000000000a']);
  });

  it('skips the ids of a loaded document', () => {
    const source = createIdSource(fixed('abcdef012345'));
    source.reserve(['abcdef012345', 'abcdef012347', '1a2b3c4d', 'not an id']);
    source.reserve(['abcdef012346']);
    const next = source.next();
    expect(['abcdef012345', 'abcdef012346', 'abcdef012347']).not.toContain(next);
    expect(next > 'abcdef012347').toBe(true);
  });
});
