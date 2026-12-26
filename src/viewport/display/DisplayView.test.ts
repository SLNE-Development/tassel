// The Display view's renderer in node: three's scene graph and controls are real, only the renderer and the DOM are stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPreferences } from '../../core/preferences';
import { DisplayView } from './DisplayView';

/* eslint-disable @typescript-eslint/no-explicit-any */
const renderers = vi.hoisted(() => {
  const element = () => ({
    style: {} as Record<string, string>,
    clientWidth: 800,
    clientHeight: 600,
    appendChild() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    getRootNode() {
      return this;
    },
    get ownerDocument() {
      return this;
    },
  });
  Object.assign(globalThis, {
    document: { createElement: element },
    window: { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  return { made: [] as any[], init: () => Promise.resolve() as Promise<void> };
});

vi.mock('three/webgpu', async (importOriginal) => {
  class WebGPURenderer {
    readonly domElement = document.createElement('canvas');
    readonly threeHandler = vi.fn();
    onDeviceLost: (info: { message: string }) => void = this.threeHandler;
    init = () => renderers.init();
    setPixelRatio() {}
    setSize() {}
    dispose() {}
    constructor(readonly parameters: Record<string, unknown>) {
      renderers.made.push(this);
    }
  }
  const actual = await importOriginal<typeof import('three/webgpu')>();
  class PMREMGenerator {
    fromScene = () => ({ texture: new actual.Texture(), dispose() {} });
    dispose() {}
  }
  return { ...actual, WebGPURenderer, PMREMGenerator };
});

const onUnavailable = vi.fn();
let view: DisplayView;
const make = () => {
  view = new DisplayView(document.createElement('div'), { onGizmo() {}, onGizmoEnd() {}, onOverlay() {}, onUnavailable });
  return renderers.made.at(-1);
};
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  renderers.init = () => Promise.resolve();
  onUnavailable.mockClear();
});

afterEach(() => view.dispose());

describe('Display renderer', () => {
  it('uses a reversed depth buffer, as the modelling viewport does', () => {
    expect(make().parameters).toMatchObject({ reversedDepthBuffer: true });
  });

  it('reports a lost device once and keeps three’s own handling', () => {
    const renderer = make();
    renderer.onDeviceLost({ message: 'driver reset' });
    renderer.onDeviceLost({ message: 'driver reset' });
    expect(renderer.threeHandler).toHaveBeenCalledTimes(2);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(onUnavailable.mock.calls[0][0]).toMatchObject({ reason: 'lost', detail: 'driver reset' });
  });

  it('reports a renderer that cannot start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderers.init = () => Promise.reject(new Error('no adapter'));
    make();
    await settle();
    expect(onUnavailable.mock.calls).toMatchObject([[{ reason: 'init-failed', detail: 'no adapter' }]]);
  });

  it('ignores a camera reset before the first document sync (a view that was just remounted)', () => {
    make();
    expect(() => view.resetCamera()).not.toThrow();
  });

  describe('mouse navigation (the mapping of the 3D view)', () => {
    const ROTATE = 0;
    const DOLLY = 1;
    const PAN = 2;
    const press = (button: number, modifiers: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => {
      (view as any).onNavigationDown({ button, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers });
      return { perspective: (view as any).orbit.mouseButtons, flat: (view as any).orthoOrbit.mouseButtons };
    };

    it('keeps the display view\'s own buttons with Lowpo, on every press, whatever the tables were before', () => {
      make();
      const own = { perspective: { LEFT: ROTATE, MIDDLE: DOLLY, RIGHT: PAN }, flat: { LEFT: PAN, MIDDLE: DOLLY, RIGHT: PAN } };
      for (const modifiers of [{}, { shiftKey: true }, { ctrlKey: true }, { altKey: true }]) {
        for (const button of [0, 1, 2]) expect(press(button, modifiers), `${button} ${JSON.stringify(modifiers)}`).toEqual(own);
      }
      // After another preset, back to Lowpo: the tables come back too.
      (view as any).applyNavigation({ ...defaultPreferences, navigationPreset: 'blender' });
      press(2);
      (view as any).applyNavigation({ ...defaultPreferences, navigationPreset: 'lowpo' });
      expect(press(2, { shiftKey: true })).toEqual(own);
    });

    it('follows the preset', () => {
      make();
      (view as any).applyNavigation({ ...defaultPreferences, navigationPreset: 'blender' });
      expect(press(2).perspective.RIGHT).toBeNull();
      expect(press(1, { ctrlKey: true }).perspective.MIDDLE).toBe(DOLLY);
      expect(press(0).perspective.LEFT).toBe(ROTATE);
    });

    it('takes the speeds and the zoom target of the 3D view', () => {
      make();
      (view as any).applyNavigation({ ...defaultPreferences, orbitSpeed: 2, invertOrbit: true, panSpeed: 0.5, zoomSpeed: 2, invertZoom: true, zoomToCursor: true });
      const orbit = (view as any).orbit;
      expect([orbit.rotateSpeed, orbit.panSpeed, orbit.zoomSpeed, orbit.zoomToCursor]).toEqual([-2, 0.5, -2, true]);
    });
  });

  it('says nothing about a device that is lost by disposing', () => {
    const renderer = make();
    view.dispose();
    renderer.onDeviceLost({ message: 'destroyed' });
    expect(onUnavailable).not.toHaveBeenCalled();
  });
});
