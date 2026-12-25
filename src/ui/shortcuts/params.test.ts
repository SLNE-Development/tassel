import { describe, expect, it, vi } from 'vitest';
import { commands } from '../../core/commands';
import { buildParams, fieldsOf, isQuery, validateParams, type Field } from './params';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const field = (command: string, name: string): Field => fieldsOf(command).find((f) => f.name === name)!;

describe('the form of a command', () => {
  it('has a field for every parameter of every command', () => {
    for (const c of commands.filter((x) => !x.internal)) expect(fieldsOf(c.id).map((f) => f.name), c.id).toEqual(Object.keys(c.params.shape));
  });

  it('follows the schema', () => {
    expect(field('scene.add_primitive', 'type')).toMatchObject({ kind: 'enum', required: true });
    expect(field('scene.add_primitive', 'position')).toMatchObject({ kind: 'vec3', required: false });
    expect(field('scene.add_primitive', 'segments')).toMatchObject({ kind: 'number', integer: true });
    expect(field('scene.add_primitive', 'groupId')).toMatchObject({ kind: 'string', nullable: true });
    expect(field('paint.create_texture', 'width')).toMatchObject({ kind: 'number', min: 16, required: false });
    expect(field('scene.set_visible', 'visible')).toMatchObject({ kind: 'boolean', required: true });
    expect(field('scene.select', 'ids')).toMatchObject({ kind: 'list' });
    expect(field('render.set_settings', 'sun')).toMatchObject({ kind: 'object' });
    expect(field('scene.add_mesh', 'faces')).toMatchObject({ kind: 'json' });
  });

  it('builds only what was entered', () => {
    const fields = fieldsOf('scene.add_primitive');
    expect(buildParams(fields, { type: 'cube', name: '', position: ['1', '2,5', '0'], segments: '8' })).toEqual({ type: 'cube', position: [1, 2.5, 0], segments: 8 });
    expect(buildParams(fields, {})).toEqual({});
    expect(buildParams(fieldsOf('scene.select'), { ids: ['a', ''] })).toEqual({ ids: ['a'] });
    expect(buildParams(fieldsOf('material.assign'), {})).toEqual({});
    expect(() => buildParams(fieldsOf('scene.add_mesh'), { faces: '[[' })).toThrow();
  });

  it('sends null only when "none" was chosen', () => {
    // Left empty, the required value is missing: the material is not stripped.
    expect(validateParams('material.assign', buildParams(fieldsOf('material.assign'), { materialId: '' })).ok).toBe(false);
    expect(buildParams(fieldsOf('material.assign'), { materialId: null })).toEqual({ materialId: null });
    expect(validateParams('material.assign', { materialId: null }).ok).toBe(true);
    // Optional nullable fields can be cleared too.
    expect(field('scene.add_primitive', 'groupId')).toMatchObject({ nullable: true, required: false });
    expect(buildParams(fieldsOf('scene.add_primitive'), { type: 'cube', groupId: null })).toEqual({ type: 'cube', groupId: null });
    // A choice of "none" for a field that knows no null counts as nothing.
    expect(buildParams(fieldsOf('scene.add_primitive'), { name: null })).toEqual({});
  });

  it('leaves an empty optional object out', () => {
    for (const c of commands.filter((x) => !x.internal)) {
      const built = buildParams(fieldsOf(c.id), Object.fromEntries(fieldsOf(c.id).filter((f) => f.kind === 'object').map((f) => [f.name, {}])));
      for (const f of fieldsOf(c.id)) if (f.kind === 'object' && !f.required) expect(built, c.id).not.toHaveProperty(f.name);
    }
  });

  it('gives long texts more than one line', () => {
    expect(field('script.run', 'code')).toMatchObject({ kind: 'string', multiline: true });
    expect(field('scene.add_primitive', 'name')).toMatchObject({ multiline: false });
  });

  it('calls unreadable number text wrong, not missing', () => {
    const check = validateParams('scene.add_primitive', buildParams(fieldsOf('scene.add_primitive'), { type: 'cube', segments: '8x' }));
    expect(check.ok ? [] : check.issues.map((i) => i.path)).toEqual(['segments']);
  });

  it('lets the schema name what is wrong', () => {
    const check = validateParams('scene.add_primitive', buildParams(fieldsOf('scene.add_primitive'), { type: 'cube', position: ['1', '', ''] }));
    expect(check.ok ? [] : check.issues.map((i) => i.path)).toEqual(['position.1', 'position.2']);
  });

  it('knows the queries', () => {
    for (const id of ['scene.query', 'app.get_state', 'export.file', 'minecraft.export_json', 'texture.export', 'uv.get']) expect(isQuery(id), id).toBe(true);
    for (const id of ['scene.select_all', 'view.set_tool', 'import.file']) expect(isQuery(id), id).toBe(false);
  });
});
