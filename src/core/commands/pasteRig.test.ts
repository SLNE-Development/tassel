// Pasting objects with parents, armatures, weights and keys (scene.paste_from).
import { beforeEach, describe, expect, it } from 'vitest';
import { projectToScene } from './importScene';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState } from '../types';
import { commands } from './index';
import { runCommand, type AnyCommand, type CommandContext } from './registry';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));
let app: AppState;
const ctx: CommandContext = { get: () => app, set: (update) => void (app = update(app)), services: { viewport: null, exporter: null } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params?: unknown): Promise<any> => runCommand(byId.get(id)!, ctx, params);
const doc = () => activeDoc(app);
const state = () => doc().state;
const setState = (change: (s: DocState) => DocState) => ctx.set((a) => ({ ...a, docs: { ...a.docs, [a.activeDocId]: { ...doc(), state: change(state()) } } }));
const key = (frame: number, value: [number, number, number]) => ({ frame, value, interpolation: 'linear' as const });

async function rig() {
  const armId: string = (await run('armature.create', { name: 'Arm', bones: [{ name: 'B1', head: [0, 0, 0], tail: [0, 1, 0] }] })).id;
  const body: string = (await run('scene.add_primitive', { type: 'cube', name: 'Body' })).id;
  const parent: string = (await run('scene.add_primitive', { type: 'cube', name: 'Parent', position: [5, 0, 0] })).id;
  const child: string = (await run('scene.add_primitive', { type: 'cube', name: 'Child', position: [6, 0, 0] })).id;
  const worn: string = (await run('scene.add_primitive', { type: 'cube', name: 'Worn' })).id;
  const boneId = state().objects[armId].armature!.bones[0].id;
  const count = state().objects[body].mesh.positions.length / 3;
  const rest = (id: string, extra: object) => ({ ...state().objects[id], ...extra });
  setState((s) => ({
    ...s,
    objects: {
      ...s.objects,
      [body]: rest(body, { skin: { armatureId: armId }, mesh: { ...s.objects[body].mesh, weights: { bones: [boneId], vertices: Array.from({ length: count }, () => [0, 1]) } } }),
      [child]: rest(child, { parentId: parent }),
      [worn]: rest(worn, { parentId: armId, parentBone: boneId }),
    },
    animation: {
      fps: 24,
      frameCount: 48,
      camera: [],
      tracks: { [parent]: { position: [key(0, [5, 0, 0]), key(10, [7, 0, 0])] }, [child]: { position: [key(0, [1, 0, 0]), key(10, [1, 2, 0])] } },
      bones: { [armId]: { [boneId]: { rotation: [key(0, [0, 0, 0]), key(5, [0, 30, 0])] } } },
      clip: { id: 'c1', name: 'One' },
    },
  }));
  return { armId, body, parent, child, worn, boneId };
}

beforeEach(() => {
  app = createAppState();
});

describe('scene.paste_from with rig data', () => {
  it('keeps links, skin, weights and the bone parent; only top-level keys move with the offset', async () => {
    const ids = await rig();
    const res = await run('scene.paste_from', { fromDocumentId: doc().id, ids: [ids.armId, ids.body, ids.parent, ids.child, ids.worn], offset: [0, 0, 10] });
    const copies = res.objects.map((o: { id: string }) => state().objects[o.id]);
    const by = (name: string) => copies.find((o: { name: string }) => o.name.startsWith(name));
    const [arm, body, parent, child, worn] = ['Arm', 'Body', 'Parent', 'Child', 'Worn'].map(by);
    expect(child.parentId).toBe(parent.id);
    expect(body.skin?.armatureId).toBe(arm.id);
    expect(body.mesh.weights?.bones).toEqual([ids.boneId]);
    expect(worn).toMatchObject({ parentId: arm.id, parentBone: ids.boneId });
    expect(state().animation!.tracks[parent.id].position![0].value).toEqual([5, 0, 10]);
    expect(state().animation!.tracks[child.id].position![0].value).toEqual([1, 0, 0]);
    expect(state().animation!.bones?.[arm.id]).toBeUndefined();
    expect(res.warnings.join(' ')).toMatch(/bones of "Arm"/);
  });

  it('drops the keys of a child pasted without its parent, with a warning', async () => {
    const ids = await rig();
    const res = await run('scene.paste_from', { fromDocumentId: doc().id, ids: [ids.child] });
    const copy = state().objects[res.objects[0].id];
    expect(copy.parentId).toBeUndefined();
    expect(state().animation!.tracks[copy.id]).toBeUndefined();
    expect(res.warnings.join(' ')).toMatch(/space of a parent/);
  });

  it('drops the weights of a mesh pasted without its armature, and the bone parent without the armature', async () => {
    const ids = await rig();
    const res = await run('scene.paste_from', { fromDocumentId: doc().id, ids: [ids.body, ids.worn] });
    const [body, worn] = res.objects.map((o: { id: string }) => state().objects[o.id]);
    expect(body.skin).toBeUndefined();
    expect(body.mesh.weights).toBeUndefined();
    expect(worn.parentBone).toBeUndefined();
    expect(res.warnings.join(' ')).toMatch(/armature it is bound to/);
  });
});

describe('projectToScene warnings', () => {
  it('names other clips with keys of the objects, bone keys that only another clip has, and the root object', async () => {
    const ids = await rig();
    setState((s) => {
      const { bones: _bones, ...active } = s.animation!;
      return {
        ...s,
        animation: active,
        clips: {
          order: ['c1', 'c2'],
          others: { c2: { fps: 24, frameCount: 10, camera: [], tracks: { [ids.parent]: { position: [key(0, [0, 0, 0])] } }, bones: { [ids.armId]: { [ids.boneId]: { rotation: [key(0, [0, 0, 0])] } } }, clip: { id: 'c2', name: 'Two' } } },
        },
        rootObject: ids.parent,
      };
    });
    const whole = projectToScene(state()).warnings.join(' | ');
    expect(whole).toMatch(/other clip/);
    expect(whole).toMatch(/bones of "Arm"/);
    expect(whole).toMatch(/root object/);
    expect(projectToScene(state(), new Set([ids.parent])).warnings.join(' | ')).not.toMatch(/root object/);
  });
});
