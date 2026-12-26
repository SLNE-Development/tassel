// What the commands accept survives serialize -> parse.
import { beforeEach, describe, expect, it } from 'vitest';
import { commands } from './commands/index';
import { runCommand, type AnyCommand, type CommandContext } from './commands/registry';
import { MAX_KEY_FRAME } from './animation';
import { importJavaModel } from './minecraft/javaImport';
import { parseProject, serializeProject } from './project';
import { activeDoc, createAppState, createDoc } from './state';
import { MIN_SCALE } from './transformMath';
import type { AppState, DocState, Vec3 } from './types';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));
let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
const state = (): DocState => activeDoc(app).state;
const cube = async (scale?: Vec3): Promise<string> => (await run('scene.add_primitive', { type: 'cube', ...(scale ? { scale } : {}) })).id;
const reopen = (compact: boolean) => parseProject(serializeProject(activeDoc(app), { compact })).state;
/** The document opens again from both forms (`compact` is what saving writes). */
function opens(): DocState {
  reopen(false);
  return reopen(true);
}
const scaleKeys = (id: string) => state().animation!.tracks[id].scale!.map((k) => k.value);
const nonZero = (values: readonly Vec3[]) => values.every((v) => v.every((s) => s !== 0 && Number.isFinite(s)));

beforeEach(() => {
  app = createAppState();
});

describe('scale keys near 0 (#332)', () => {
  it('add_motion keeps a smallest scale', async () => {
    const id = await cube([0.01, 0.01, 0.01]);
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, scale: 0.00001 });
    expect(nonZero(scaleKeys(id))).toBe(true);
    opens();
  });

  it('add_motion on an object with a static scale of 0 writes no 0 keys', async () => {
    const id = await cube();
    await run('scene.set_transform', { items: [{ id, scale: [1, 0, 1] }] });
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, scale: 2 });
    expect(nonZero(scaleKeys(id))).toBe(true);
    opens();
  });

  it('the fall preset three times in a row stays readable', async () => {
    const id = await cube();
    for (const from of [0, 30, 60]) await run('anim.preset', { ids: [id], preset: 'fall', fromFrame: from, durationFrames: 20 });
    expect(nonZero(scaleKeys(id))).toBe(true);
    opens();
  });

  it('a smallest scale key below a huge new parent stays a scale, not 0', async () => {
    const parent = await cube();
    const child = await cube();
    await run('scene.set_transform', { items: [{ id: parent, scale: [1e9, 1e9, 1e9] }] });
    await run('anim.set_key', { ids: [child], frame: 0, scale: [1e-6, 1e-6, 1e-6] });
    await run('scene.set_parent', { ids: [child], parentObjectId: parent });
    expect(nonZero(scaleKeys(child))).toBe(true);
    opens();
  });

  it('a tiny local scale key keeps a scale when its tiny parent is removed', async () => {
    const parent = await cube();
    const child = await cube();
    await run('scene.set_parent', { ids: [child], parentObjectId: parent });
    await run('scene.set_transform', { items: [{ id: parent, scale: [1e-8, 1e-8, 1e-8] }] });
    await run('anim.set_key', { ids: [child], frame: 0, scale: [1e-7, 1e-7, 1e-7], space: 'local' });
    await run('scene.set_parent', { ids: [child], parentObjectId: null });
    expect(nonZero(scaleKeys(child))).toBe(true);
    opens();
  });

  it('keeps the sign of a mirrored object', async () => {
    const id = await cube([-0.001, 1, 1]);
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, scale: 1e-9 });
    expect(scaleKeys(id).at(-1)![0]).toBeLessThan(0);
    opens();
  });

  it('instance motions with a tiny factor write no 0 keys', async () => {
    const asset = await cube();
    const set = (await run('instances.add', { asset, items: [{ position: [0, 0, 0] }] })).id;
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 10, scale: 1e-300 });
    expect(nonZero(state().objects[set].instances!.tracks!.i1.scale!.map((k) => k.value))).toBe(true);
    opens();
  });

  it('saves coordinates beyond float32 clamped, so the file opens and saves again unchanged', async () => {
    const asset = await cube();
    const set = (await run('instances.add', { asset, items: [{ position: [1e39, 0, 0] }] })).id;
    const mesh = (await run('scene.add_mesh', { positions: [1e39, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] })).id;
    const text = serializeProject(activeDoc(app), { compact: true });
    const loaded = parseProject(text);
    const x = loaded.state.objects[set].instances!.items[0].position[0];
    expect(Number.isFinite(x)).toBe(true);
    expect(x).toBeGreaterThan(3e38);
    expect(Number.isFinite(loaded.state.objects[mesh].mesh.positions[0])).toBe(true);
    expect(loaded.state.objects[mesh].mesh.positions[0]).toBe(x);
    // From the second save on the text no longer changes (the first one may order fields differently).
    const again = serializeProject(createDoc(loaded.name, loaded.state), { compact: true });
    expect(serializeProject(createDoc(loaded.name, parseProject(again).state), { compact: true })).toBe(again);
    // The clamped values themselves are written the same each time.
    const floatsOf = (json: string) => JSON.stringify(JSON.parse(json).objects.map((o: { mesh?: { p: string }; instances?: { items: { t: string } } }) => o.mesh?.p ?? o.instances?.items.t));
    expect(floatsOf(again)).toBe(floatsOf(text));
  });
});

describe('limits of commands and file schema (#145)', () => {
  const animatedSet = async () => {
    const asset = await cube();
    return (await run('instances.add', { asset, items: [{ position: [0, 0, 0] }, { position: [10, 0, 0] }] })).id as string;
  };

  it('instances.add_motion refuses frames a file cannot hold, stagger included', async () => {
    const set = await animatedSet();
    await expect(run('instances.add_motion', { set, fromFrame: 0, toFrame: MAX_KEY_FRAME + 1, hide: true })).rejects.toThrow();
    await expect(run('instances.add_motion', { set, fromFrame: 0, toFrame: 10, hide: true, stagger: { from: [0, 0], secondsPerMeter: 1e9 } })).rejects.toThrow(String(MAX_KEY_FRAME));
    expect(state().objects[set].instances!.tracks).toBeUndefined();
    await run('instances.add_motion', { set, fromFrame: MAX_KEY_FRAME - 10, toFrame: MAX_KEY_FRAME, hide: true });
    opens();
  });

  describe('transforms and keys past the double range', () => {
    const save = (): string => serializeProject(activeDoc(app), { compact: true });
    /** save -> load succeeds, every number of the loaded state is finite, and load -> save -> load -> save is stable. */
    function savesStably(): DocState {
      const first = save();
      const loaded = parseProject(first);
      const second = serializeProject(createDoc(loaded.name, loaded.state), { compact: true });
      const again = parseProject(second);
      expect(serializeProject(createDoc(again.name, again.state), { compact: true })).toBe(second);
      expect(second).toBe(first);
      return loaded.state;
    }
    const finiteVecs = (values: readonly Vec3[]) => values.every((v) => v.every(Number.isFinite));

    it('scene.set_transform then scene.transform_objects translate 1e308', async () => {
      const id = await cube();
      await run('scene.set_transform', { items: [{ id, position: [1e308, 0, 0] }] });
      await run('scene.transform_objects', { ids: [id], translate: [1e308, 0, 0] });
      expect(state().objects[id].transform.position[0]).toBe(Infinity);
      expect(finiteVecs([savesStably().objects[id].transform.position])).toBe(true);
    });

    it('scene.transform_objects scale 1e200 twice', async () => {
      const id = await cube();
      await run('scene.transform_objects', { ids: [id], scale: 1e200 });
      await run('scene.transform_objects', { ids: [id], scale: 1e200 });
      expect(state().objects[id].transform.scale[0]).toBe(Infinity);
      expect(finiteVecs([savesStably().objects[id].transform.scale])).toBe(true);
    });

    it('anim.add_motion translate 1e308 on position 1e308', async () => {
      const id = await cube();
      await run('scene.set_transform', { items: [{ id, position: [1e308, 0, 0] }] });
      await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, translate: [1e308, 0, 0] });
      const loaded = savesStably();
      expect(finiteVecs(loaded.animation!.tracks[id].position!.map((k) => k.value))).toBe(true);
    });

    it('anim.add_motion scale 1e200 on scale 1e200', async () => {
      const id = await cube();
      await run('scene.set_transform', { items: [{ id, scale: [1e200, 1, 1] }] });
      await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, scale: 1e200 });
      const loaded = savesStably();
      expect(finiteVecs(loaded.animation!.tracks[id].scale!.map((k) => k.value))).toBe(true);
    });

    it('a NaN axis of a scale key is saved as MIN_SCALE, other NaN as 0', async () => {
      const id = await cube();
      await run('anim.set_key', { ids: [id], frame: 0, position: [1, 2, 3], scale: [2, 2, 2] });
      const asset = await cube();
      const set = (await run('instances.add', { asset, items: [{ position: [0, 0, 0] }] })).id as string;
      await run('instances.add_motion', { set, fromFrame: 0, toFrame: 10, scale: 2 });
      // What arithmetic such as Infinity * 0 would leave behind.
      const doc = activeDoc(app);
      const s = doc.state;
      const track = s.animation!.tracks[id];
      const inst = s.objects[set].instances!;
      const tracks = Object.fromEntries(Object.entries(inst.tracks!).map(([k, t]) => [k, { ...t, scale: t.scale!.map((key) => ({ ...key, value: [NaN, key.value[1], NaN] as Vec3 })) }]));
      const state: DocState = {
        ...s,
        animation: { ...s.animation!, tracks: { ...s.animation!.tracks, [id]: { ...track, position: [{ ...track.position![0], value: [NaN, 2, 3] }], scale: [{ ...track.scale![0], value: [NaN, 2, NaN] }] } } },
        objects: { ...s.objects, [set]: { ...s.objects[set], instances: { ...inst, tracks } } },
      };
      app = { ...app, docs: { ...app.docs, [app.activeDocId]: { ...doc, state } } };
      // save -> load succeeds; from the second save on the text no longer changes (the state was built by hand,
      // so the first save may order fields differently).
      const loaded = parseProject(save()).state;
      const second = serializeProject(createDoc('x', loaded), { compact: true });
      const again = parseProject(second);
      expect(serializeProject(createDoc('x', again.state), { compact: true })).toBe(second);
      expect(loaded.animation!.tracks[id].scale![0].value).toEqual([MIN_SCALE, 2, MIN_SCALE]);
      expect(loaded.animation!.tracks[id].position![0].value).toEqual([0, 2, 3]);
      for (const t of Object.values(loaded.objects[set].instances!.tracks!)) for (const key of t.scale!) expect([key.value[0], key.value[2]]).toEqual([MIN_SCALE, MIN_SCALE]);
    });
  });

  it('opens a model that names a texture variable ""', () => {
    const { state: imported } = importJavaModel(JSON.stringify({ textures: { '': 'block/stone' }, elements: [{ from: [0, 0, 0], to: [1, 1, 1], faces: { up: { texture: '#' } } }] }), { fileName: 'x' });
    const loaded = parseProject(serializeProject(createDoc('x', imported), { compact: true })).state;
    expect(Object.values(loaded.textures).map((t) => t.java!.key)).toEqual(['']);
  });
});
