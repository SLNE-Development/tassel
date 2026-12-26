import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const keysOf = (fields: { key: string }[]) => fields.map((f) => f.key);

describe('the fields of the last-action panel', () => {
  it('offer the rows of bridge and none for the vertex list of connect', async () => {
    const { fieldsOf } = await import('./LastOpPanel');
    expect(keysOf(fieldsOf('mesh.bridge'))).toContain('segments');
    expect(keysOf(fieldsOf('mesh.connect'))).not.toContain('vertices');
  });

  it('offer nothing for the edge marks: marking and clearing are separate actions', async () => {
    const { shown } = await import('./LastOpPanel');
    expect(shown['mesh.mark_seam']({ clear: true })).toEqual([]);
    expect(shown['mesh.mark_sharp']({})).toEqual([]);
    expect(shown['uv.seams_from_islands']({})).toEqual(['replace']);
  });

  it('offer the method and, by method, angle, margin or axis of an unwrap; the conformal one only the margin', async () => {
    const { shown } = await import('./LastOpPanel');
    expect(shown['uv.unwrap']({ method: 'smart' })).toEqual(['method', 'angle', 'margin']);
    expect(shown['uv.unwrap']({ method: 'box' })).toEqual(['method', 'margin']);
    expect(shown['uv.unwrap']({ method: 'lscm' })).toEqual(['method', 'margin']);
    expect(shown['uv.unwrap']({ method: 'cylinder' })).toEqual(['method', 'axis']);
  });

  it('hide the clean-up switch of dissolve when vertices are dissolved', async () => {
    const { shown } = await import('./LastOpPanel');
    const { execute } = await import('../app/store');
    await execute('document.new', {});
    await execute('scene.add_primitive', { type: 'cube' });
    await execute('edit.enter');
    // The element mode is vertex mode after entering: no explicit kind means vertices.
    expect(shown['mesh.dissolve']({})).toEqual(['kind']);
    expect(shown['mesh.dissolve']({ kind: 'vertices' })).toEqual(['kind']);
    expect(shown['mesh.dissolve']({ kind: 'edges' })).toEqual(['kind', 'cleanup']);
    await execute('edit.set_element_mode', { mode: 'face' });
    expect(shown['mesh.dissolve']({})).toEqual(['kind', 'cleanup']);
    await execute('edit.exit');
  });

  it('offer only the factor of a slide, not the neighbour it goes towards', async () => {
    const { fieldsOf, shown } = await import('./LastOpPanel');
    expect(keysOf(fieldsOf('mesh.slide'))).toEqual(expect.arrayContaining(['factor', 'toward']));
    expect(shown['mesh.slide']({ factor: 0.5, toward: 3 })).toEqual(['factor']);
  });
});
