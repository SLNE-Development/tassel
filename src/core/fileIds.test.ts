import { describe, expect, it, vi } from 'vitest';
import { parseProject } from './project';
import { newId } from './state';

const object = (id: string) => ({ id, name: id, visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { positions: [], faces: [] } });

describe('ids of an opened file (#150)', () => {
  it('are not handed out again, and short ids stay', () => {
    // The first call seeds the id source: the file holds the ids it would hand out first.
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('abcdef01-2345-4000-8000-000000000000');
    const taken = ['abcdef012345', 'abcdef012346', '1a2b3c4d'];
    const { state } = parseProject(JSON.stringify({ format: 'tessel', version: 1, name: 'x', objects: taken.map(object) }));
    expect(state.order).toEqual(taken);
    expect(taken).not.toContain(newId());
    vi.restoreAllMocks();
  });
});
