// The engine itself in node: three's controls and scene graph are real, only what needs a GPU or a DOM is stubbed.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MOUSE } from 'three/webgpu';
import { execute, useApp } from '../app/store';
import { activeDoc, createAppState } from '../core/state';
import type { DocState } from '../core/types';
import { en } from '../i18n/en';
import { de } from '../i18n/de';
import { cancelKnife, startKnife } from '../ui/knifeTool';
import { paintSession } from '../ui/paint/session';
import { pixelTools } from '../ui/pixel/pixelTools';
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
    /** three's own handler, which the engine must keep calling. */
    readonly threeHandler = vi.fn();
    onDeviceLost: (info: { message: string }) => void = this.threeHandler;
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

  it('says the object is gone, not the raw command error, when the document is closed while the drag waits in the queue', async () => {
    const first = useApp.getState().activeDocId;
    await editCube();
    await run('document.new', {});
    await run('document.switch', { id: first });
    startDrag();
    moveGizmo(1);
    const closing = run('document.close', {}, first);
    await release();
    await closing;

    expect(toasts()).toHaveLength(1);
    expect(messages('dragTargetGone')).toContain(toasts()[0]);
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

describe('edit tools over a gizmo handle', () => {
  it('ignore the gizmo axis that was left when the gizmo went off', async () => {
    const element = () => ({ style: { setProperty() {} }, setAttribute() {}, append() {}, replaceChildren() {}, appendChild() {}, remove() {} });
    const dom = document as unknown as { createElementNS?: () => unknown };
    const original = dom.createElementNS;
    dom.createElementNS = element;
    onTestFinished(() => {
      if (original) dom.createElementNS = original;
      else delete dom.createElementNS;
    });
    await run('scene.add_primitive', { type: 'cube' });
    await run('edit.enter');
    await run('mesh.select_all');
    inside.syncIfNeeded();
    // The mouse rests on a handle: the gizmo found its axis while it was still on.
    inside.gizmo.axis = 'X';
    expect(inside.tools.host.onGizmo()).toBe(true);

    startKnife();

    expect(inside.gizmo.enabled).toBe(false);
    expect(inside.tools.host.onGizmo()).toBe(false);
    cancelKnife();
    expect(inside.gizmo.enabled).toBe(true);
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

  it('says the object is gone, not the raw command error, when the document is closed while the drag waits in the queue', async () => {
    const first = useApp.getState().activeDocId;
    await run('scene.add_primitive', { type: 'cube' });
    await run('document.new', {});
    await run('document.switch', { id: first });
    startDrag();
    moveGizmo(1);
    // Closing is queued first, so the drag's command starts after the document is gone.
    const closing = run('document.close', {}, first);
    await release();
    await closing;

    expect(Object.hasOwn(useApp.getState().docs, first)).toBe(false);
    expect(toasts()).toHaveLength(1);
    expect(messages('dragTargetGone')).toContain(toasts()[0]);
  });

  it('moves a follower by the dragged amount although an agent changed the active object after the gizmo was placed', async () => {
    const { id: a } = await run('scene.add_primitive', { type: 'cube' });
    const { id: b } = await run('scene.add_primitive', { type: 'cube' });
    await run('scene.set_transform', { items: [{ id: a, position: [1, 0, 0] }, { id: b, position: [-9, 0, 0] }] });
    await run('scene.select', { ids: [a, b] });
    inside.syncIfNeeded();
    const held = inside.gizmo.object;
    const attachedTo = [a, b].find((id) => inside.entries.get(id).group === held)!;
    const other = attachedTo === a ? b : a;
    const otherX = state().objects[other].transform.position[0];
    // The agent makes the other object the active one in the frame before the press: no sync has run yet.
    await run('scene.select', { ids: [attachedTo, other] });
    expect(state().activeId).toBe(other);

    inside.gizmo.axis = 'X';
    inside.gizmo.dragging = true;
    moveGizmo(1);
    expect(inside.entries.get(other).group.position.x).toBeCloseTo(otherX + 1);
    await release();

    expect(state().objects[other].transform.position[0]).toBeCloseTo(otherX + 1);
  });
});

describe('screenshot during a gizmo drag', () => {
  const shot = (shading?: 'wireframe' | 'material') => engine.service.screenshot({ width: 64, height: 64, view: 'current', fit: false, ...(shading ? { shading } : {}) });
  /** The scene each picture and redraw went to, in order. */
  const rendered = (): unknown[] => inside.renderer.render.mock.calls.map(([scene]: [unknown]) => scene);
  const positionOf = (id: string) => inside.entries.get(id).group.position.x;

  async function cube(): Promise<string> {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    return id;
  }

  it('leaves the drag running and draws the document apart, so that the rest of the drag counts', async () => {
    const id = await cube();
    const x = state().objects[id].transform.position[0];
    startDrag();
    moveGizmo(0.5);
    // An agent changes what the gizmo would attach to and takes a picture with a look of its own.
    await run('view.set_tool', { tool: 'select' });
    inside.renderer.render.mockClear();
    await shot('wireframe');

    expect(rendered()[0]).toBe(inside.backStage.scene);
    expect(inside.gizmo.object).toBe(inside.entries.get(id).group);
    expect(inside.gizmo.axis).toBe('X');
    expect(positionOf(id)).toBe(x + 0.5);
    moveGizmo(0.5);
    await release();
    expect(state().objects[id].transform.position[0]).toBe(x + 1);
  });

  it('does not sync the scene on screen when the drag begins while it waits for textures', async () => {
    const id = await cube();
    let decoded!: () => void;
    const waiting = new Promise<void>((resolve) => (decoded = resolve));
    inside.surfaces.settled = vi.fn().mockReturnValueOnce(waiting).mockReturnValue(null);
    const picture = shot('material');
    await settle();
    startDrag();
    moveGizmo(1);
    await run('view.set_tool', { tool: 'select' });
    inside.renderer.render.mockClear();
    decoded();
    await picture;

    expect(rendered()[0]).toBe(inside.backStage.scene);
    expect(inside.gizmo.object).toBe(inside.entries.get(id).group);
    expect(inside.gizmo.axis).toBe('X');
    await release();
  });

  it('keeps the dragged objects of an animated document where they are while the camera is moved', async () => {
    const id = await cube();
      // Keyed away from the static pose, so every sync of the screen would put it back there.
    await run('anim.set_key', { ids: [id], frame: 0, position: [2, 0, 0] });
    startDrag();
    moveGizmo(1);
    // An agent's change, after which a sync would pose the object anew.
    await run('anim.set_key', { ids: [id], frame: 10, position: [4, 0, 0] });
    const doc = { id: useApp.getState().activeDocId, state: state() };
    engine.service.getCamera(doc);
    engine.service.setCamera({ position: [3, 3, 3] }, doc);
    engine.service.setView('top', doc);
    engine.service.frame([], doc);
    // A look of its own: the picture that used to sync the scene on screen.
    await shot('wireframe');

    expect(positionOf(id)).toBe(3);
    await release();
  });
});

describe('group gizmo drag', () => {
  it.each(['rotate', 'scale'])('changes nothing when the gizmo is pressed for %s and not moved', async (tool) => {
    const { id: a } = await run('scene.add_primitive', { type: 'cube' });
    const { id: b } = await run('scene.add_primitive', { type: 'cube' });
    await run('scene.set_transform', { items: [{ id: a, rotation: [0, 120, 0] }] });
    await run('scene.select', { ids: [a, b] });
    await run('view.set_tool', { tool });
    const before = state();
    const steps = activeDoc(useApp.getState()).past.length;

    startDrag();
    await release();

    expect(state()).toBe(before);
    expect(activeDoc(useApp.getState()).past).toHaveLength(steps);
  });
});

describe('gizmo press after the store changed since the last sync', () => {
  it('rotates the objects the group gizmo was placed for, not the selection of the moment', async () => {
    const { id: a } = await run('scene.add_primitive', { type: 'cube' });
    const { id: b } = await run('scene.add_primitive', { type: 'cube' });
    await run('scene.set_transform', { items: [{ id: a, position: [-3, 0, 0] }, { id: b, position: [3, 0, 0] }] });
    await run('scene.select', { ids: [a, b] });
    await run('view.set_tool', { tool: 'rotate' });
    inside.syncIfNeeded();
    expect(inside.gizmo.object).toBe(inside.groupPivot);
    // An agent narrows the selection in the frame before the press; no sync has run yet.
    await run('scene.select', { ids: [a] });
    const before = state().objects[b].transform.position;

    inside.gizmo.axis = 'Y';
    inside.gizmo.dragging = true;
    inside.groupPivot.rotateY(Math.PI / 2);
    inside.gizmo.dispatchEvent({ type: 'objectChange' });
    await release();

    expect(state().objects[b].transform.position).not.toEqual(before);
    expect(toasts()).toEqual([]);
  });

  it('poses the bone the bone pivot was placed for, not the active bone of the moment', async () => {
    const { id } = await run('armature.create', {
      name: 'Rig',
      bones: [
        { name: 'A', head: [0, 0, 0], tail: [0, 1, 0] },
        { name: 'B', head: [2, 0, 0], tail: [2, 1, 0] },
      ],
    });
    await run('armature.enter', { id, mode: 'pose' });
    await run('armature.select_bones', { bones: ['A'] });
    inside.syncIfNeeded();
    expect(inside.gizmo.object).toBe(inside.bonePivot);
    // An agent makes the other bone active in the frame before the press; no sync has run yet.
    await run('armature.select_bones', { bones: ['B'] });
    const bones = () => state().objects[id].armature!.bones;
    const [a, b] = ['A', 'B'].map((name) => bones().find((bone) => bone.name === name)!.id);
    expect(state().rig?.activeBone).toBe(b);

    inside.gizmo.axis = 'X';
    inside.gizmo.dragging = true;
    moveGizmo(1);
    await release();

    const pose = state().objects[id].armature!.pose;
    expect(pose?.[a]?.position?.[0]).toBeCloseTo(1);
    expect(pose?.[b]).toBeUndefined();
    expect(toasts()).toEqual([]);
  });

  it('does not drag a bone that was deleted since the bone pivot was placed', async () => {
    const { id } = await run('armature.create', {
      name: 'Rig',
      bones: [
        { name: 'A', head: [0, 0, 0], tail: [0, 1, 0] },
        { name: 'B', head: [2, 0, 0], tail: [2, 1, 0] },
      ],
    });
    await run('armature.enter', { id, mode: 'pose' });
    await run('armature.select_bones', { bones: ['A'] });
    inside.syncIfNeeded();
    // The other bone is active by the time the placed one is deleted: the old engine would drag it.
    await run('armature.select_bones', { bones: ['B'] });
    await run('armature.delete_bones', { armatureId: id, bones: ['A'] });
    expect(state().rig?.activeBone).not.toBeNull();
    const before = state().objects[id].armature;

    inside.gizmo.axis = 'X';
    inside.gizmo.dragging = true;
    moveGizmo(1);
    await release();

    expect(inside.drag).toBeNull();
    expect(state().objects[id].armature).toBe(before);
    expect(toasts()).toEqual([]);
  });

  it.each([
    ['pose', 'edit'],
    ['edit', 'pose'],
  ] as const)('does not drag when the mode went from %s to %s since the bone pivot was placed', async (from, to) => {
    const { id } = await run('armature.create', { name: 'Rig', bones: [{ name: 'A', head: [0, 0, 0], tail: [0, 1, 0] }] });
    await run('armature.enter', { id, mode: from });
    await run('armature.select_bones', { bones: ['A'] });
    await run('pose.set', { armatureId: id, items: [{ bone: 'A', position: [0, 0, 3] }] });
    inside.syncIfNeeded();
    expect(inside.gizmo.object).toBe(inside.bonePivot);
    await run('armature.enter', { id, mode: to });
    await run('armature.select_bones', { bones: ['A'] });
    const before = state().objects[id].armature;

    inside.gizmo.axis = 'X';
    inside.gizmo.dragging = true;
    moveGizmo(1);
    await release();

    expect(inside.drag).toBeNull();
    expect(state().objects[id].armature).toBe(before);
    expect(toasts()).toEqual([]);
  });

  it('moves the vertices of the object the edit pivot sits in, and says so if another one is edited by now', async () => {
    const { id: a } = await run('scene.add_primitive', { type: 'cube' });
    await run('edit.enter');
    await run('mesh.select', { indices: [0] });
    inside.syncIfNeeded();
    const { id: b } = await run('scene.add_primitive', { type: 'cube' });
    await run('edit.enter');
    await run('mesh.select', { indices: [0] });
    expect(state().edit?.objectId).toBe(b);
    const before = state().objects[b].mesh;

    inside.gizmo.axis = 'X';
    inside.gizmo.dragging = true;
    moveGizmo(1);
    await release();

    expect(state().objects[b].mesh).toBe(before);
    expect(state().objects[a].mesh.positions[0]).toBe(before.positions[0]);
    expect(toasts()).toHaveLength(1);
    expect(messages('dragLeftEditMode')).toContain(toasts()[0]);
  });
});

describe('disposal in the middle of a drag or stroke', () => {
  const steps = () => activeDoc(useApp.getState()).past.length;

  it('commits an object drag once, as far as it got', async () => {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    const x = state().objects[id].transform.position[0];
    const before = steps();
    startDrag();
    moveGizmo(1);
    engine.dispose();
    // A disposed gizmo hears no more pointer events.
    await settle();

    expect(state().objects[id].transform.position[0]).toBe(x + 1);
    expect(steps()).toBe(before + 1);
    expect(toasts()).toEqual([]);
  });

  it('commits an edit mode drag once', async () => {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    await run('edit.enter');
    await run('mesh.select', { indices: [0] });
    const x = state().objects[id].mesh.positions[0];
    const before = steps();
    startDrag();
    moveGizmo(1);
    engine.dispose();
    await settle();

    expect(state().objects[id].mesh.positions[0]).toBeCloseTo(x + 1);
    expect(steps()).toBe(before + 1);
  });

  it('ends a running paint stroke, smooth or pixel', () => {
    const end = vi.spyOn(paintSession, 'end').mockImplementation(() => {});
    const up = vi.spyOn(pixelTools, 'up').mockImplementation(() => {});
    inside.paintView.painting = true;
    inside.pixelPaintView.dragging = true;
    engine.dispose();
    expect(end).toHaveBeenCalledTimes(1);
    expect(up).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe('a rebuilt engine', () => {
  it('knows the imported camera before it was ever drawn', async () => {
    engine.service.setCamera({ position: [1, 2, 3], target: [0, 1, 0] });
    const poses = engine.exportCameras();
    engine.dispose();
    // As the viewport does it: right after construction, before the renderer is ready.
    engine = new ViewportEngine(document.createElement('div') as unknown as HTMLElement);
    engine.importCameras(poses);

    expect(engine.service.getCamera()).toEqual({ position: [1, 2, 3], target: [0, 1, 0] });
  });
});

describe('a lost graphics device', () => {
  const lose = () => inside.renderer.onDeviceLost({ message: 'GPU reset' });

  it('reaches three\'s own handler and makes the engine unavailable', async () => {
    const unavailable = vi.fn();
    engine.dispose();
    engine = new ViewportEngine(document.createElement('div') as unknown as HTMLElement, unavailable);
    inside = engine;
    await inside.ready;
    lose();

    expect(inside.renderer.threeHandler).toHaveBeenCalledWith({ message: 'GPU reset' });
    expect(unavailable).toHaveBeenCalledWith(expect.objectContaining({ reason: 'lost', detail: 'GPU reset' }));
    await expect(engine.service.screenshot({ width: 64, height: 64, view: 'current', fit: false })).rejects.toThrow('The graphics device was lost (GPU reset).');
  });

  it('is only passed to three after dispose', async () => {
    const unavailable = vi.fn();
    engine.dispose();
    engine = new ViewportEngine(document.createElement('div') as unknown as HTMLElement, unavailable);
    inside = engine;
    await inside.ready;
    engine.dispose();
    lose();

    expect(inside.renderer.threeHandler).toHaveBeenCalledTimes(1);
    expect(unavailable).not.toHaveBeenCalled();
  });
});

describe('a camera call before the renderer is ready', () => {
  it.each(['active', 'given'])('does not leave material shading without its environment (%s document)', async (which) => {
    engine.dispose();
    await run('view.set_shading', { shading: 'material' });
    engine = new ViewportEngine(document.createElement('div') as unknown as HTMLElement);
    inside = engine;
    engine.service.getCamera(which === 'given' ? { id: useApp.getState().activeDocId, state: state() } : undefined);
    await inside.ready;

    expect(inside.scene.environment).not.toBeNull();
  });
});

describe('edit mode picking through the orthographic camera', () => {
  it('does not select the hidden vertex of a cube', async () => {
    await run('view.set_tool', { tool: 'select' });
    useApp.setState((app) => ({ preferences: { ...app.preferences, viewportProjection: 'orthographic' } }));
    await run('scene.add_primitive', { type: 'cube' });
    await run('edit.enter');
    engine.service.setView('iso');
    inside.syncIfNeeded();

    // A box over the whole viewport.
    inside.onPointerDown({ button: 0, clientX: 0, clientY: 0 });
    inside.onPointerMove({ clientX: 799, clientY: 599 });
    inside.onPointerUp({ button: 0, clientX: 799, clientY: 599, shiftKey: false });
    await settle();

    expect(state().edit?.vertices).toHaveLength(7);
  });
});

describe('the preview of an edit mode drag that was committed to a document in the background', () => {
  it('is taken back, as nothing rebuilds it for that document', async () => {
    const first = useApp.getState().activeDocId;
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    await run('edit.enter');
    await run('mesh.select', { indices: [0] });
    startDrag();
    const view = inside.entries.get(id).edit;
    const x = view.vertexPositions[0];
    moveGizmo(1);
    expect(view.vertexPositions[0]).toBeCloseTo(x + 1);
    await run('document.new', {});
    await release();

    expect(state(first).objects[id].mesh.positions[0]).toBeCloseTo(x + 1);
    expect(view.vertexPositions[0]).toBe(x);
  });
});

describe('a picture of the studio view during a drag', () => {
  it('is drawn with the materials, as the screen shows them', async () => {
    const { id } = await run('scene.add_primitive', { type: 'cube' });
    await run('material.create', { name: 'Stone', assignTo: [id] });
    useApp.setState({ renderer: 'studio' });
    startDrag();
    const drawn: unknown[] = [];
    inside.renderer.render.mockImplementation((scene: any) => {
      if (scene !== inside.backStage?.scene) return;
      scene.traverse((object: any) => object.userData.id === id && drawn.push(object.material));
    });
    await engine.service.screenshot({ width: 64, height: 64, view: 'current', fit: false });

    expect(drawn).toHaveLength(1);
    expect(inside.clay).not.toContain(drawn[0]);
    await release();
  });
});

const setPreferences = (changes: Partial<ReturnType<typeof useApp.getState>['preferences']>) => useApp.setState((app) => ({ preferences: { ...app.preferences, ...changes } }));

describe('the viewport preferences', () => {
  it('set the camera controls, the gizmo and the grid', () => {
    setPreferences({ orbitSpeed: 2, invertOrbit: true, panSpeed: 1.5, zoomSpeed: 2, invertZoom: true, zoomToCursor: true, gizmoSize: 1.5, gridMode: 'fixed', gridSize: 0.5, gridMajorEvery: 4 });
    expect(inside.orbit.rotateSpeed).toBe(-2);
    expect(inside.orbit.panSpeed).toBe(1.5);
    expect(inside.orbit.zoomSpeed).toBeLessThan(0);
    expect(inside.orbit.zoomToCursor).toBe(true);
    expect(inside.gizmo.size).toBe(1.5);
    expect(inside.grid.layout).toEqual({ mode: 'fixed', size: 0.5, majorEvery: 4 });
  });

  it('set the width and the colour of the selection outline', () => {
    const automatic = inside.outlineMaterials[0].linewidth;
    expect([2, 3]).toContain(automatic);
    setPreferences({ outlineWidth: 5, selectionColor: '#33aa55' });
    expect(inside.outlineMaterials[0].linewidth).toBe(5);
    expect(inside.outlineMaterials[0].color.getHexString()).toBe('33aa55');
    setPreferences({ outlineWidth: 0, selectionColor: '' });
    expect(inside.outlineMaterials[0].linewidth).toBe(automatic);
    expect(inside.outlineMaterials[0].color.getHexString()).not.toBe('33aa55');
  });

  it('limit the resolution', () => {
    (globalThis as any).window.devicePixelRatio = 3;
    try {
      setPreferences({ maxPixelRatio: 1.5 });
      expect(inside.renderer.getPixelRatio()).toBe(1.5);
      setPreferences({ maxPixelRatio: 4 });
      expect(inside.renderer.getPixelRatio()).toBe(3);
    } finally {
      (globalThis as any).window.devicePixelRatio = 1;
    }
  });

  it('give the live view manual clip planes, but never a picture', async () => {
    setPreferences({ clipMode: 'manual', clipNear: 0.5, clipFar: 300 });
    inside.renderNow();
    expect([inside.camera.near, inside.camera.far]).toEqual([0.5, 300]);

    const cameras: any[] = [];
    // The picture has a camera of its own; the live view draws again afterwards, with its own planes.
    inside.renderer.render.mockImplementation((_scene: unknown, camera: any) => camera !== inside.camera && cameras.push({ near: camera.near, far: camera.far }));
    await engine.service.screenshot({ width: 64, height: 64, view: 'current', fit: false });
    expect(cameras.length).toBeGreaterThan(0);
    for (const camera of cameras) expect([camera.near, camera.far]).not.toEqual([0.5, 300]);

    // Back to automatic: the live view fits its planes again.
    setPreferences({ clipMode: 'auto' });
    inside.renderNow();
    expect(inside.camera.far).not.toBe(300);
  });
});

describe('the mouse navigation of the viewport', () => {
  const press = (button: number, modifiers: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => {
    inside.onNavigationDown({ button, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers });
    return inside.orbit.mouseButtons;
  };

  it('is Lowpo by default: left is never the camera, middle and right orbit, Shift pans', () => {
    expect(press(0).LEFT).toBeNull();
    expect(press(1).MIDDLE).toBe(MOUSE.ROTATE);
    expect(press(2).RIGHT).toBe(MOUSE.ROTATE);
    // Held Shift three swaps rotate and pan; ROTATE is what pans then.
    expect(press(2, { shiftKey: true }).RIGHT).toBe(MOUSE.ROTATE);
  });

  it('follows the preset: with Blender the right button is free and Ctrl+middle zooms', () => {
    setPreferences({ navigationPreset: 'blender' });
    expect(press(2).RIGHT).toBeNull();
    expect(press(1, { ctrlKey: true }).MIDDLE).toBe(MOUSE.DOLLY);
    expect(press(1).MIDDLE).toBe(MOUSE.ROTATE);
  });

  it('follows an own mapping', () => {
    setPreferences({ navigationPreset: 'own', navigationOwn: { orbit: { button: 'right', modifier: 'none' }, pan: { button: 'right', modifier: 'alt' }, zoom: { button: 'middle', modifier: 'none' } } });
    expect(press(2).RIGHT).toBe(MOUSE.ROTATE);
    expect(press(2, { altKey: true }).RIGHT).toBe(MOUSE.PAN);
    expect(press(1).MIDDLE).toBe(MOUSE.DOLLY);
  });
});
