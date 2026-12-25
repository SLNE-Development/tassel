// The engine itself in node: three's controls and scene graph are real, only what needs a GPU or a DOM is stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../app/store';
import { activeDoc, createAppState } from '../core/state';
import type { DocState } from '../core/types';
import { en } from '../i18n/en';
import { de } from '../i18n/de';
import { notifyError } from '../ui/toast';
import { ViewportEngine } from './engine';

vi.hoisted(() => {
  const element = () => ({
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    appendChild() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    getRootNode() {
      return this;
    },
    get ownerDocument() {
      return this;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: () => ({ drawImage() {}, fillRect() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillText() {}, measureText: () => ({ width: 0 }) }),
    toDataURL: () => 'data:image/png;base64,AA==',
  });
  const stubs = {
    document: { createElement: element },
    window: { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  };
  Object.assign(globalThis, stubs);
});

vi.mock('three/webgpu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three/webgpu')>();
  class WebGPURenderer {
    readonly domElement = document.createElement('canvas');
    readonly backend = { isWebGPUBackend: true };
    readonly reversedDepthBuffer = true;
    readonly render = vi.fn();
    onDeviceLost: (info: { message: string }) => void = vi.fn();
    private pixelRatio = 1;
    init = () => Promise.resolve();
    setPixelRatio(ratio: number) {
      this.pixelRatio = ratio;
    }
    getPixelRatio() {
      return this.pixelRatio;
    }
    setSize() {}
    dispose() {}
  }
  class PMREMGenerator {
    fromScene = () => ({ texture: new actual.Texture(), dispose() {} });
    dispose() {}
  }
  return { ...actual, WebGPURenderer, PMREMGenerator };
});

vi.mock('./preview/controller', () => ({
  PreviewController: class {
    setOptions() {}
    setPalette() {}
    setPixelRatio() {}
    beforeDraw() {}
    suspend = () => () => {};
    dispose() {}
  },
}));

vi.mock('../studio/StudioRenderer', () => ({ StudioRenderer: class {} }));

vi.mock('../ui/toast', async (importOriginal) => ({ ...(await importOriginal<typeof import('../ui/toast')>()), notifyError: vi.fn() }));

/* eslint-disable @typescript-eslint/no-explicit-any */
let engine: ViewportEngine;
/** The engine's private parts, which the tests drive. */
let inside: any;

const settle = () => new Promise((resolve) => setTimeout(resolve));
const state = (docId = useApp.getState().activeDocId): DocState => useApp.getState().docs[docId].state;
const run = (id: string, params?: unknown, documentId?: string): Promise<any> => execute(id, params, documentId ? { documentId } : undefined);
const toasts = () => vi.mocked(notifyError).mock.calls.map(([error]) => (error as Error).message);
const messages = (key: 'dragTargetGone' | 'dragLeftEditMode' | 'dragMeshChanged') => [en.viewportNotices[key], de.viewportNotices[key]];

async function makeEngine(): Promise<void> {
  engine = new ViewportEngine(document.createElement('div') as unknown as HTMLElement);
  inside = engine;
  await inside.ready;
}

/** Starts a gizmo drag as TransformControls does, after the scene is up to date. */
function startDrag(): void {
  inside.syncIfNeeded();
  expect(inside.gizmo.object).toBeDefined();
  inside.gizmo.axis = 'X';
  inside.gizmo.dragging = true;
}

/** Moves whatever the gizmo holds along X, as a pointer movement does. */
function moveGizmo(dx: number): void {
  inside.gizmo.object.position.x += dx;
  inside.gizmo.dispatchEvent({ type: 'objectChange' });
}

async function release(): Promise<void> {
  inside.gizmo.dragging = false;
  await settle();
}

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  vi.mocked(notifyError).mockClear();
  await run('view.set_tool', { tool: 'move' });
  await makeEngine();
});

afterEach(() => engine.dispose());

describe('edit mode gizmo drag', () => {
  /** A new cube in edit mode with vertex 0 selected. */
  async function editCube(): Promise<string> {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    await run('edit.enter');
    await run('mesh.select', { indices: [0] });
    return id;
  }
  const vertexX = (docId: string, id: string, v: number) => state(docId).objects[id].mesh.positions[v * 3];

  it('moves the dragged vertex of the dragged document after a tab switch', async () => {
    const first = useApp.getState().activeDocId;
    const a = await editCube();
    const { id: second } = await run('document.new', {});
    const b = await editCube();
    await run('document.switch', { id: first });
    const x = vertexX(first, a, 0);

    startDrag();
    moveGizmo(1);
    await run('document.switch', { id: second });
    await release();

    expect(vertexX(first, a, 0)).toBeCloseTo(x + 1);
    expect(vertexX(second, b, 0)).toBe(x);
    expect(toasts()).toEqual([]);
  });

  it('moves the dragged vertex although another one was selected meanwhile, and keeps that selection', async () => {
    const doc = useApp.getState().activeDocId;
    const id = await editCube();
    const before = state().objects[id].mesh;

    startDrag();
    moveGizmo(1);
    await run('mesh.select', { indices: [7] });
    await release();

    expect(vertexX(doc, id, 0)).toBeCloseTo(before.positions[0] + 1);
    expect(vertexX(doc, id, 7)).toBe(before.positions[21]);
    expect(state().edit?.vertices).toEqual([7]);
  });

  it.each([
    ['Edit Mode was left', () => run('edit.exit'), 'dragLeftEditMode'],
    ['the object was deleted', async () => (await run('edit.exit'), run('scene.delete_objects', { ids: [activeDoc(useApp.getState()).state.activeId] })), 'dragTargetGone'],
    ['the topology changed', () => run('mesh.delete'), 'dragMeshChanged'],
  ] as const)('commits nothing and says so when %s', async (_, change, message) => {
    await editCube();
    startDrag();
    moveGizmo(1);
    await change();
    const after = state();
    await release();

    expect(state()).toBe(after);
    expect(toasts()).toHaveLength(1);
    expect(messages(message)).toContain(toasts()[0]);
  });
});

describe('object gizmo drag', () => {
  it('is committed to the document it started in after a tab switch', async () => {
    const first = useApp.getState().activeDocId;
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    const before = state().objects[id].transform.position;

    startDrag();
    moveGizmo(1);
    const { id: second } = await run('document.new', {});
    await release();

    expect(state(first).objects[id].transform.position).toEqual([before[0] + 1, before[1], before[2]]);
    expect(state(second).order).toEqual([]);
    expect(toasts()).toEqual([]);
  });
});
