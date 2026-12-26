import { describe, expect, it, vi } from 'vitest';
import { Box3, Color, PerspectiveCamera, Vector3, type WebGPURenderer } from 'three/webgpu';
import { defaultPreferences } from '../core/preferences';
import { resolveTheme, selectionColors } from '../core/themes';
import { Stage } from './docScene';
import { defaultGridLayout, gridStep, GroundGrid } from './grid';
import { clipPlanesOf, gridLayoutOf } from './viewSettings';

const renderer = () => ({ render: vi.fn(), reversedDepthBuffer: true }) as unknown as WebGPURenderer & { render: ReturnType<typeof vi.fn> };
const bounds = new Box3(new Vector3(-1, 0, -1), new Vector3(1, 2, 1));

describe('the grid preferences', () => {
  it('are today\'s grid by default', () => {
    expect(gridLayoutOf(defaultPreferences)).toEqual(defaultGridLayout);
  });

  it('size the cells by power of ten in automatic mode and by gridSize in fixed mode', () => {
    const grid = new GroundGrid();
    const target = new Vector3();
    grid.update(target, 40);
    expect(grid.object.children[0].scale.x).toBe(gridStep(40));
    expect(gridStep(40)).toBe(10);
    expect(grid.setLayout({ mode: 'fixed', size: 0.25, majorEvery: 10 })).toBe(true);
    grid.update(target, 40);
    expect(grid.object.children[0].scale.x).toBe(0.25);
    // The same layout again changes nothing.
    expect(grid.setLayout({ mode: 'fixed', size: 0.25, majorEvery: 10 })).toBe(false);
    grid.dispose();
  });

  it('draw every n-th line as a major line', () => {
    const grid = new GroundGrid();
    const palette = { background: '#000000', gridMinor: '#111111', gridMajor: '#ffffff', axisX: '#ff0000', axisZ: '#0000ff' } as Parameters<GroundGrid['setPalette']>[0];
    grid.setPalette(palette);
    const lines = grid.object.children[0] as unknown as { geometry: { getAttribute(name: string): { getX(i: number): number } } };
    const colour = () => lines.geometry.getAttribute('color');
    // Line i = 0 is the first of four vertices per index; index -200 + k starts at vertex 4 * k.
    const isMajor = (index: number) => colour().getX((index + 200) * 4) === new Color('#ffffff').r;
    expect([isMajor(0), isMajor(10), isMajor(5)]).toEqual([true, true, false]);
    grid.setLayout({ mode: 'auto', size: 1, majorEvery: 5 });
    expect([isMajor(0), isMajor(10), isMajor(5), isMajor(3)]).toEqual([true, true, true, false]);
    grid.dispose();
  });
});

describe('the clip plane preferences', () => {
  it('are automatic by default and manual only when asked', () => {
    expect(clipPlanesOf(defaultPreferences)).toBeNull();
    expect(clipPlanesOf({ clipMode: 'manual', clipNear: 0.5, clipFar: 300 })).toEqual({ near: 0.5, far: 300 });
    // The far plane always lies beyond the near one.
    expect(clipPlanesOf({ clipMode: 'manual', clipNear: 50, clipFar: 1 })).toEqual({ near: 50, far: 100 });
  });

  it('are used by the stage only when passed in (the live view), never otherwise', () => {
    const stage = new Stage();
    const target = new Vector3();
    const live = new PerspectiveCamera(40, 1);
    live.position.set(0, 2, 10);
    stage.draw(renderer(), live, target, undefined, bounds, { near: 0.5, far: 300 });
    expect([live.near, live.far]).toEqual([0.5, 300]);

    // A picture is drawn without them, whatever the preferences say, and fits its own planes.
    const picture = new PerspectiveCamera(40, 1);
    picture.position.set(0, 2, 10);
    stage.draw(renderer(), picture, target, undefined, bounds);
    expect(picture.near).not.toBe(0.5);
    expect(picture.far).not.toBe(300);
    stage.dispose();
  });
});

describe('the selection colour', () => {
  const theme = resolveTheme({ ...defaultPreferences }, true);

  it('is the theme\'s accent while it is empty', () => {
    expect(selectionColors(theme, '')).toEqual({ accent: theme.colors.accent, accentActive: theme.accentActive, highlight: theme.highlight });
  });

  it('replaces the accent, the highlight and what the active object derives from it', () => {
    const own = selectionColors(theme, '#33aa55');
    expect(own.accent).toBe('#33aa55');
    expect(own.highlight).toBe('#33aa55');
    expect(own.accentActive).not.toBe('#33aa55');
    expect(own.accentActive).toMatch(/^#[0-9a-f]{6}$/);
  });
});
