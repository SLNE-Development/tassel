// What the commands accept survives serialize -> parse, and files written with values the loader used to
// refuse still open.
import { beforeEach, describe, expect, it } from 'vitest';
import { commands } from './commands/index';
import { runCommand, type AnyCommand, type CommandContext } from './commands/registry';
import { MAX_KEY_FRAME } from './animation';
import { importJavaModel } from './minecraft/javaImport';
import { parseProject, serializeProject } from './project';
import { activeDoc, createAppState, createDoc } from './state';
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
/** A file as an earlier version could have written it: `edit` changes the plain JSON. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadEdited(edit: (file: any) => void): DocState {
  const file = JSON.parse(serializeProject(activeDoc(app)));
  edit(file);
  return parseProject(JSON.stringify(file)).state;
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

  it('opens a file with 0 in a scale key', async () => {
    const id = await cube();
    await run('anim.set_key', { ids: [id], frame: 0, scale: [1, 1, 1] });
    const loaded = loadEdited((file) => (file.animation.tracks[id].scale[0].value = [1, 0, 0]));
    expect(loaded.animation!.tracks[id].scale![0].value).toEqual([1, 1e-6, 1e-6]);
  });

  it('opens files whose transforms or keys became null or infinite', async () => {
    const id = await cube();
    const set = (await run('instances.add', { asset: id, items: [{ position: [0, 0, 0] }] })).id;
    await run('anim.set_key', { ids: [id], frame: 0 });
    const loaded = loadEdited((file) => {
      file.objects[0].transform = { position: [null, 1, 2], rotation: [0, null, 0], scale: [null, 2, 2] };
      file.objects[1].instances.items[0].position = [null, 0, 0];
      file.animation.tracks[id].position[0].value = [null, 0, 0];
      file.animation.tracks[id].scale[0].value = [null, 1, 1];
    });
    expect(loaded.objects[id].transform).toEqual({ position: [0, 1, 2], rotation: [0, 0, 0], scale: [1, 2, 2] });
    expect(loaded.objects[set].instances!.items[0].position).toEqual([0, 0, 0]);
    expect(loaded.animation!.tracks[id].scale![0].value).toEqual([1, 1, 1]);
  });

  it('opens a compact file after an overflow to infinity', async () => {
    const asset = await cube();
    const set = (await run('instances.add', { asset, items: [{ position: [1e39, 0, 0] }] })).id;
    const mesh = (await run('scene.add_mesh', { positions: [1e39, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] })).id;
    const loaded = reopen(true);
    expect(loaded.objects[set].instances!.items[0].position).toEqual([0, 0, 0]);
    expect(loaded.objects[mesh].mesh.positions.slice(0, 3)).toEqual([0, 0, 0]);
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

  it('clamps and drops instance keys beyond the last frame', async () => {
    const set = await animatedSet();
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 10, translate: [0, 1, 0] });
    const key = (frame: number | null, y: number) => ({ frame, value: [0, y, 0], interpolation: 'linear' });
    const loaded = loadEdited((file) => {
      file.objects[1].instances.tracks.i1.position = [key(0, 0), key(2_000_000, 1), key(3_000_000, 2)];
      file.objects[1].instances.tracks.i2.position = [key(2_000_000, 7), key(null, 8)];
    });
    const tracks = loaded.objects[set].instances!.tracks!;
    expect(tracks.i1.position!.map((k) => [k.frame, k.value[1]])).toEqual([[0, 0], [MAX_KEY_FRAME, 1]]);
    expect(tracks.i2.position!.map((k) => [k.frame, k.value[1]])).toEqual([[MAX_KEY_FRAME, 7]]);
  });

  // Repairs run before any size limit of the schema, so they must stay linear.
  it('repairs a very long list of keys beyond the last frame quickly', async () => {
    const set = await animatedSet();
    await run('instances.add_motion', { set, fromFrame: 0, toFrame: 10, translate: [0, 1, 0] });
    const loaded = loadEdited((file) => {
      file.objects[1].instances.tracks.i1.position = Array.from({ length: 200_000 }, (_, i) => ({ frame: MAX_KEY_FRAME + 1 + i, value: [0, i, 0] }));
    });
    expect(loaded.objects[set].instances!.tracks!.i1.position!.map((k) => [k.frame, k.value[1]])).toEqual([[MAX_KEY_FRAME, 0]]);
  }, 10_000);

  it('shortens a long "by" text of the write log', async () => {
    const id = await cube();
    await run('anim.add_motion', { ids: [id], fromFrame: 0, toFrame: 10, translate: [1, 0, 0] });
    const loaded = loadEdited((file) => (file.animation.writes[0].by = `camera.shots_set:${'x'.repeat(190)}`));
    expect(loaded.animation!.writes![0].by).toHaveLength(200);
  });

  it('opens a model that names a texture variable ""', () => {
    const { state: imported } = importJavaModel(JSON.stringify({ textures: { '': 'block/stone' }, elements: [{ from: [0, 0, 0], to: [1, 1, 1], faces: { up: { texture: '#' } } }] }), { fileName: 'x' });
    const loaded = parseProject(serializeProject(createDoc('x', imported), { compact: true })).state;
    expect(Object.values(loaded.textures).map((t) => t.java!.key)).toEqual(['']);
  });

  it('drops the flipbook of a texture that is no strip of square frames', async () => {
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAC0lEQVR4nGNgQAcAABIAAeRVjecAAAAASUVORK5CYII=';
    const { id } = await run('texture.add', { name: 'strip', mimeType: 'image/png', data: PNG, width: 2, height: 3 });
    const loaded = loadEdited((file) => (file.textures[0].animation = { frametime: 1, interpolate: false }));
    expect(loaded.textures[id].animation).toBeUndefined();
  });
});
