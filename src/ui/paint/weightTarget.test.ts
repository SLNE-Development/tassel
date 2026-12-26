import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../toast', async (original) => ({ ...(await original<typeof import('../toast')>()), notifyError: vi.fn(), notifyInfo: vi.fn() }));

import { execute, selectActiveDoc, selectDocState, useApp } from '../../app/store';
import { maxStrokePoints } from '../../core/rig/weightPaint';
import { pairsOf } from '../../core/rig/weights';
import { notifyError, notifyInfo } from '../toast';
import { createAppState } from '../../core/state';
import type { Vec3 } from '../../core/types';
import { paintSession } from './session';

const doc = () => selectActiveDoc(useApp.getState());
const state = () => selectDocState(useApp.getState());
const target = paintSession.vertexTarget;

let mesh = '';
let boneId = '';

async function settled(): Promise<void> {
  await vi.waitFor(() => expect(target.painting).toBe(false));
}

/** The weight of the bone at vertex `v` in the document. */
function weightOf(v: number): number {
  const weights = state().objects[mesh].mesh.weights!;
  const i = weights.bones.indexOf(boneId);
  return pairsOf(weights.vertices[v]).find(([b]) => b === i)?.[1] ?? 0;
}

const brush = (over = {}) => ({ objectId: mesh, bone: boneId, mode: 'add' as const, radius: 0.5, strength: 0.5, mirror: false, locked: [] as string[], ...over });

describe('VertexTarget', () => {
  beforeEach(async () => {
    vi.mocked(notifyError).mockClear();
    vi.mocked(notifyInfo).mockClear();
    useApp.setState(createAppState(), true);
    const { id: armature } = (await execute('armature.create', { name: 'Rig', bones: [{ name: 'A', head: [0, 0, 0], tail: [0, 1, 0] }, { name: 'B', parent: 'A', connected: true, tail: [0, 2, 0] }] })) as { id: string };
    mesh = ((await execute('scene.add_primitive', { type: 'uv_sphere', radius: 1, position: [0, 1, 0] })) as { id: string }).id;
    await execute('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    boneId = state().objects[armature].armature!.bones[1].id;
  });

  it('previews with the weights the command then commits: one undo step, nothing before the pointer is released', async () => {
    const past = doc().past.length;
    const positions = state().objects[mesh].mesh.positions;
    const top = [0, 1, 2].map((k) => positions[k]) as Vec3;
    expect(target.begin(brush())).toBe(true);
    // Two points far apart: the target puts the points between them.
    target.add([top]);
    target.add([[top[0] + 0.6, top[1], top[2]]]);
    const preview = target.preview!;
    expect(preview.objectId).toBe(mesh);
    const shown = Array.from({ length: positions.length / 3 }, (_, v) => preview.weightOf(v));
    expect(Math.max(...shown)).toBeGreaterThan(0);
    expect(doc().past).toHaveLength(past);
    target.end();
    await settled();
    expect(doc().past).toHaveLength(past + 1);
    shown.forEach((w, v) => expect(weightOf(v)).toBeCloseTo(w, 9));
    expect(target.preview).toBeNull();
  });

  it('cuts a stroke that has too many points at the limit, says so once, and commits what it has', async () => {
    const past = doc().past.length;
    const positions = state().objects[mesh].mesh.positions;
    const top = [0, 1, 2].map((k) => positions[k]) as Vec3;
    const limit = maxStrokePoints(positions.length / 3, 'add', false);
    expect(target.begin(brush({ radius: 0.01 }))).toBe(true);
    target.add([top]);
    // A drag far longer than the limit allows at this brush size.
    target.add([[top[0] + 500, top[1], top[2]]]);
    target.add([[top[0] + 900, top[1], top[2]]]);
    expect(target.preview!.points).toBe(limit);
    expect(notifyInfo).toHaveBeenCalledTimes(1);
    target.end();
    await settled();
    expect(doc().past).toHaveLength(past + 1);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('ignores the pointer once the tab has changed, and commits nothing', async () => {
    const past = doc().past.length;
    const active = useApp.getState().activeDocId;
    expect(target.begin(brush())).toBe(true);
    useApp.setState({ activeDocId: 'another' });
    target.add([[0, 1, 0]]);
    useApp.setState({ activeDocId: active });
    target.end();
    await settled();
    expect(doc().past).toHaveLength(past);
  });

  it('does not start for a mesh that is not bound, and locks of other armatures are left out', async () => {
    const { id: loose } = (await execute('scene.add_primitive', { type: 'cube' })) as { id: string };
    expect(target.begin(brush({ objectId: loose }))).toBe(false);
    const past = doc().past.length;
    expect(target.begin(brush({ locked: ['from-another-armature'] }))).toBe(true);
    target.add([[0, 0, 1]]);
    target.end();
    await settled();
    // The command accepted it (an unknown lock would have been an error) and the weights changed.
    expect(notifyError).not.toHaveBeenCalled();
    expect(doc().past).toHaveLength(past + 1);
    expect(Array.from({ length: state().objects[mesh].mesh.positions.length / 3 }, (_, v) => weightOf(v)).some((w) => w > 0)).toBe(true);
  });
});
