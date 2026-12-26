// Rig and clip data through the save / repair path that master's file repair and saved-state rules shape.
import { describe, expect, it } from 'vitest';
import { parseProject, serializeProject } from './project';
import { sameFileContent } from './savedState';
import { createDoc, emptyDocState, newId } from './state';
import type { DocState, SceneObject } from './types';

const cube = { positions: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1], faces: [[0, 3, 2, 1]] };
const empty = { positions: [], faces: [] };
const t = (x = 0) => ({ position: [x, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] });
const object = (id: string, name: string, mesh: object, extra: object = {}) =>
  ({ id, name, visible: true, transform: t(), mesh, modifiers: [], smooth: false, groupId: null, materialId: null, ...extra }) as unknown as SceneObject;
const key = (frame: number, value: [number, number, number]) => ({ frame, value, interpolation: 'linear' as const });

const ARM = 'arm00000001a';
const CHILD = 'chi00000001a';
const [ROOT, TIP] = ['aaaaaaaaaaa1', 'bone0002'];

function rigState(boneId = ROOT): DocState {
  const armature = {
    bones: [
      { id: boneId, name: 'Root', parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], length: 1 },
      { id: TIP, name: 'Tip', parentId: boneId, position: [0, 1, 0], rotation: [0, 0, 0], length: 0.5 },
    ],
    pose: {},
  };
  const objects = { [ARM]: object(ARM, 'Armature', empty, { armature }), [CHILD]: object(CHILD, 'Child', cube, { parentId: ARM, parentBone: TIP }) };
  const clip = (id: string, name: string, bones: object) => ({
    fps: 24,
    frameCount: 48,
    camera: [],
    tracks: { [CHILD]: { position: [key(0, [0, 0, 0]), key(10, [1, 0, 0])] } },
    bones: { [ARM]: bones },
    clip: { id, name },
  });
  return {
    ...emptyDocState,
    objects,
    order: [ARM, CHILD],
    animation: clip('clipwalk0001', 'Walk', { [boneId]: { rotation: [key(0, [0, 0, 0]), key(12, [0, 45, 0])] }, [TIP]: { scale: [key(0, [1, 1, 1]), key(6, [0, 1, 1])] } }),
    clips: { order: ['clipwalk0001', 'cliprun00001'], others: { cliprun00001: clip('cliprun00001', 'Run', { [TIP]: { position: [key(0, [0, 0, 0]), key(4, [0, 0.1, 0])] } }) } },
    rig: { objectId: ARM, mode: 'pose', bones: [TIP], activeBone: TIP },
  } as unknown as DocState;
}

describe('rig data in project files', () => {
  for (const compact of [false, true]) {
    it(`round-trips parents, bones, clips and bone tracks without the rig state (compact ${compact})`, () => {
      const text = serializeProject(createDoc('Rig', rigState()), { compact });
      expect(text).not.toContain('"rig"');
      const parsed = parseProject(text);
      expect(parsed.dropped).toEqual([]);
      expect(parsed.state.rig).toBeUndefined();
      expect(parsed.state.objects[CHILD]).toMatchObject({ parentId: ARM, parentBone: TIP });
      expect(parsed.state.objects[ARM].armature?.bones.map((b) => b.id)).toEqual([ROOT, TIP]);
      expect(Object.keys(parsed.state.clips!.others)).toEqual(['cliprun00001']);
      expect(parsed.state.animation!.bones![ARM][TIP].scale![1].value).toEqual([0, 1, 1]);
    });
  }

  it('repairs non-finite values in bone tracks and in other clips, and keeps a bone scale of 0', () => {
    const raw = JSON.parse(serializeProject(createDoc('Rig', rigState())));
    raw.animation.bones[ARM][ROOT].rotation[1].value = [null, 45, 0];
    raw.clips.others.cliprun00001.tracks[CHILD].position[1].value = [null, 2, 0];
    raw.clips.others.cliprun00001.tracks[CHILD].scale = [{ frame: 0, value: [0, 1, 1], interpolation: 'linear' }];
    const parsed = parseProject(JSON.stringify(raw));
    expect(parsed.state.animation!.bones![ARM][ROOT].rotation![1].value).toEqual([0, 45, 0]);
    expect(parsed.state.animation!.bones![ARM][TIP].scale![1].value).toEqual([0, 1, 1]);
    const other = parsed.state.clips!.others.cliprun00001;
    expect(other.tracks[CHILD].position![1].value).toEqual([0, 2, 0]);
    expect(other.tracks[CHILD].scale![0].value[0]).toBeGreaterThan(0);
    expect(parsed.dropped.length).toBeGreaterThan(0);
  });

  it('reserves the ids of bones and clips of a file', () => {
    // The id the source hands out next; a file that uses it must keep newId away from it.
    let next = '';
    for (let tries = 0; tries < 50 && next === ''; tries++) {
      const following = (Number.parseInt(newId(), 16) + 1).toString(16).padStart(12, '0');
      if (!/^\d+$/.test(following)) next = following;
    }
    expect(next).not.toBe('');
    const state = rigState(next);
    parseProject(serializeProject(createDoc('Rig', state)));
    expect(newId()).not.toBe(next);
  });
});

describe('saved state', () => {
  it('does not count the rig state as content', () => {
    const state = rigState();
    const { rig: _rig, ...without } = state;
    expect(sameFileContent(state, without)).toBe(true);
    expect(sameFileContent(state, { ...state, rig: { ...state.rig!, mode: 'edit' } })).toBe(true);
    expect(sameFileContent(state, { ...state, clips: { ...state.clips! } })).toBe(false);
  });
});
