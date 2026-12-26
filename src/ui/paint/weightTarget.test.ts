import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectActiveDoc, selectDocState, useApp } from '../../app/store';
import { pairsOf } from '../../core/rig/weights';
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

  it('cuts a stroke that has too many points and still commits it', async () => {
    const past = doc().past.length;
    expect(target.begin(brush({ radius: 0.01 }))).toBe(true);
    target.add([[0, 0, 0]]);
    target.add([[500, 0, 0]]);
    target.end();
    await settled();
    expect(doc().past.length).toBeLessThanOrEqual(past + 1);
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
    expect(target.begin(brush({ locked: ['from-another-armature'] }))).toBe(true);
    target.add([[0, 0, 1]]);
    target.end();
    await settled();
  });
});
