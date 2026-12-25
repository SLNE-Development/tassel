// Random editing of texture variables with a fixed seed, checking after every step that no face moved on its own and
// that the exported file shows what the editor shows.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeProject } from '../project';
import { activeDoc } from '../state';
import { cuboidFaces } from '../types';
import type { DocState } from '../types';
import { exportJavaModel, textureLocation } from './javaExport';
import { minecraftApp, type TestApp } from './testing';
import { MISSING_TEXTURE_PNG } from './javaImport';

const element = (variables: string[]) => ({
  from: [0, 0, 0],
  to: [16, 16, 16],
  faces: Object.fromEntries(cuboidFaces.map((f, i) => [f, { texture: `#${variables[i]}` }])),
});
const MODELS = [
  { textures: { a: 'block/a', b: 'block/a', c: 'block/c', s: '#a', particle: '#all', all: 'block/all', x: '#up' }, elements: [element(['a', 'b', 's', 'particle', 'x', 't'])] },
  { textures: { particle: 'block/p', a: 'block/a', side: 'block/a', e: '#particle' }, elements: [element(['particle', 'a', 'side', 'e', '0', 'particle'])] },
];
const OTHER = { textures: { a: 'block/n', side: 'block/n', '0': 'block/m', particle: 'block/o' } };
const VARIABLES = ['a', 'b', 'c', 's', 'all', 'up', 'x', 't', 'side', 'e', '0', '1'];

async function app(model: unknown): Promise<TestApp> {
  const t = await minecraftApp();
  await t.run('document.import_java', { json: JSON.stringify(model), parent: 'reference' });
  return t;
}

/** The names a variable goes through by the references. */
function chain(state: DocState, variable: string): string[] {
  const out = [variable];
  for (let next = state.java!.textureRefs?.[variable]?.slice(1); next && !out.includes(next); next = state.java!.textureRefs?.[next]?.slice(1)) out.push(next);
  return out;
}

function faces(state: DocState) {
  return new Map(
    Object.values(state.objects).flatMap((o) =>
      (o.cuboid ? cuboidFaces : []).map((f) => {
        const { texture, variable } = o.cuboid!.faces[f];
        return [`${o.id}.${f}`, { texture, variable: variable ?? (texture === null ? undefined : state.textures[texture].java!.key) }] as const;
      }),
    ),
  );
}

/** What must hold in every state. */
function check(state: DocState, step: string) {
  const owner = new Map<string, string>();
  for (const t of Object.values(state.textures)) {
    for (const name of [t.java!.key, ...(t.java!.aliases ?? [])]) {
      expect(owner.has(name) || Object.hasOwn(state.java!.textureRefs ?? {}, name) && name !== 'particle', `${step}: "${name}" twice`).toBe(false);
      owner.set(name, t.id);
    }
  }
  const particle = state.java!.particle;
  if (particle !== null) owner.set('particle', particle);
  const out = JSON.parse(exportJavaModel(state));
  /** The location a variable of the exported file leads to. */
  const resolve = (variable: string) => {
    let value: string | undefined = out.textures?.[variable];
    for (const seen = new Set<string>(); value?.startsWith('#') && !seen.has(value); value = out.textures[value.slice(1)]) seen.add(value);
    return value?.startsWith('#') ? undefined : value;
  };
  const location = (id: string | null) => (id === null ? undefined : textureLocation(state.textures[id]));
  expect(resolve('particle'), `${step}: particle`).toBe(location(particle));
  state.order.forEach((id, index) => {
    for (const f of cuboidFaces) {
      const face = state.objects[id].cuboid!.faces[f];
      if (face.variable !== undefined && face.texture !== null) {
        const end = chain(state, face.variable).find((name) => owner.has(name));
        expect(end && owner.get(end), `${step}: ${f} names "#${face.variable}"`).toBe(face.texture);
      }
      expect(resolve(out.elements[index].faces[f].texture.slice(1)), `${step}: ${f} shows`).toBe(location(face.texture));
    }
  });
}

/** Mulberry32: the same sequence for the same seed. */
function random(seed: number) {
  let a = seed;
  return <T>(values: readonly T[]): T => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return values[(((t ^ (t >>> 14)) >>> 0) % values.length)];
  };
}

describe('random edits of texture variables', () => {
  afterEach(() => vi.restoreAllMocks());

  it('never moves a face that was not meant and exports what is shown', async () => {
    // Counted ids: random ones of digits only sort first in an object, so a seed would not repeat its steps.
    let ids = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `i${String(ids++).padStart(7, '0')}-0-0-0-0`);
    const other = await app(OTHER);
    const project = serializeProject(activeDoc(other.app()));
    for (let seed = 1; seed <= 30; seed++) {
      const pick = random(seed);
      const t = await app(MODELS[seed % MODELS.length]);
      let added = 0;
      for (let i = 0; i < 40; i++) {
        const state = t.state();
        const textures = Object.values(state.textures);
        const objects = state.order.filter((id) => state.objects[id].cuboid);
        /** A texture by id or by one of its variables. */
        const texture = () => {
          const chosen = pick(textures);
          return pick([chosen.id, chosen.java!.key, ...(chosen.java!.aliases ?? []), ...(state.java!.particle === chosen.id ? ['particle'] : [])]);
        };
        const op = pick(['face', 'face', 'texture', 'texture', 'texture', 'particle', 'particle', 'add', 'remove', 'import', 'duplicate', 'undo', 'redo']);
        if (textures.length === 0 && ['face', 'texture', 'particle', 'remove'].includes(op)) continue;
        let command = '';
        let params: Record<string, unknown> = {};
        /** Whether this command may move this face, as it was before. */
        let meant = (_key: string, _face: { texture: string | null; variable?: string }) => false;
        const through = (name: string, variable: string | undefined) =>
          variable !== undefined && [state, t.state()].some((s) => chain(s, variable).includes(name));
        if (op === 'face') {
          const id = pick(objects);
          const face = pick(cuboidFaces);
          command = 'cuboid.set_face';
          params = { ids: [id], faces: [face], texture: pick([texture(), texture(), null]) };
          meant = (key) => key === `${id}.${face}`;
        } else if (op === 'texture') {
          const key = pick(VARIABLES);
          command = 'minecraft.set_texture';
          params = { texture: texture(), key };
          meant = (_k, face) => through(key, face.variable);
        } else if (op === 'particle') {
          command = 'minecraft.set_settings';
          params = { particle: pick([texture(), texture(), null]) };
          meant = (_k, face) => through('particle', face.variable);
        } else if (op === 'add') {
          command = 'texture.add';
          params = { name: `n${seed}_${added++}`, mimeType: 'image/png', data: MISSING_TEXTURE_PNG, width: 16, height: 16 };
          meant = (_k, face) => face.texture === null;
        } else if (op === 'remove') {
          const { id } = pick(textures);
          command = 'texture.remove';
          params = { id };
          meant = (_k, face) => face.texture === id;
        } else if (op === 'import') {
          if (textures.length > 6) continue;
          command = 'import.file';
          // The file needs an object; the current elements serve.
          const current = JSON.parse(serializeProject(activeDoc(t.app())));
          params = { format: 'tessel', reuseMaterials: false, name: 'other.tessel', text: JSON.stringify({ ...JSON.parse(project), objects: current.objects.slice(0, 1) }) };
        } else if (op === 'duplicate') {
          if (objects.length > 2) continue;
          command = 'scene.duplicate_objects';
          params = { ids: [pick(objects)] };
        } else {
          command = `history.${op}`;
          meant = () => true;
        }
        const step = `seed ${seed} step ${i} ${command} ${JSON.stringify({ ...params, data: undefined, text: undefined })}`;
        const before = faces(state);
        try {
          await t.run(command, params);
        } catch (error) {
          expect((error as Error).message, step).toMatch(/already used|Nothing to|ambiguous|does not exist/);
          continue;
        }
        // Imports add plain objects next to the elements.
        const now = t.state();
        const elements = { ...now, order: now.order.filter((id) => now.objects[id].cuboid) };
        for (const [key, face] of faces(elements)) {
          const was = before.get(key);
          if (was && was.texture !== face.texture) expect(meant(key, was), `${step}: ${key} (#${was.variable}) moved`).toBe(true);
        }
        check(elements, step);
      }
    }
  });
});
