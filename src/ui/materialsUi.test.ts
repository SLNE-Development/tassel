import { beforeAll, describe, expect, it, vi } from 'vitest';

const media = { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {}, matchMedia: () => media });

let ui: typeof import('./materialsUi');

beforeAll(async () => {
  ui = await import('./materialsUi');
});

const state = (activeId: string | null, objectMaterial: string | null) =>
  ({
    activeId,
    objects: activeId ? { [activeId]: { materialId: objectMaterial } } : {},
    materials: { a: { id: 'a' }, b: { id: 'b' } },
  }) as never;

describe('shownMaterialId', () => {
  it('is the material of the active object', () => {
    expect(ui.shownMaterialId(state('o', 'a'), { materialId: null, forObject: null })).toBe('a');
  });

  it('is the picked material for the object that was active when it was picked', () => {
    expect(ui.shownMaterialId(state('o', 'a'), { materialId: 'b', forObject: 'o' })).toBe('b');
    expect(ui.shownMaterialId(state(null, null), { materialId: 'b', forObject: null })).toBe('b');
  });

  it('follows another active object again', () => {
    expect(ui.shownMaterialId(state('p', 'a'), { materialId: 'b', forObject: 'o' })).toBe('a');
  });

  it('forgets a picked material that is gone, and shows nothing for an object without one', () => {
    expect(ui.shownMaterialId(state('o', null), { materialId: 'gone', forObject: 'o' })).toBeNull();
    expect(ui.shownMaterialId(state('o', 'missing'), { materialId: null, forObject: null })).toBeNull();
  });
});

describe('dragging a material', () => {
  const event = (data: Record<string, string>) =>
    ({ dataTransfer: { types: Object.keys(data), getData: (type: string) => data[type] ?? '' } }) as unknown as { dataTransfer: DataTransfer };

  it('is recognised by its own type, and gives the id back', () => {
    const drag = event({ [ui.MATERIAL_MIME]: 'a' });
    expect(ui.isMaterialDrag(drag)).toBe(true);
    expect(ui.droppedMaterial(drag)).toBe('a');
  });

  it('ignores other drags', () => {
    const other = event({ 'application/x-tessel-anim-preset': 'pop' });
    expect(ui.isMaterialDrag(other)).toBe(false);
    expect(ui.droppedMaterial(other)).toBeNull();
    expect(ui.isMaterialDrag({ dataTransfer: null })).toBe(false);
  });
});
