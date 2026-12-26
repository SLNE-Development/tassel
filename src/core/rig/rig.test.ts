// Bone matrices, skinning, weights and the file format of armatures.
import { Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { bytesToBase64 } from '../fileFormat';
import { emptyDocState } from '../state';
import { parseProject, serializeProject } from '../project';
import { transformMatrix } from '../modifiers/boolean';
import type { Armature, Bone, Doc, DocState, MeshWeights, PolyMesh, SceneObject, Transform, Vec3 } from '../types';
import { boneEnds, invert, isRestArmature, MAT, poseMatrices, restMatrices, skinMatrices } from './pose';
import { posedMesh, skin } from './skinning';
import { arcRotation, boneRotation, headTailRoll, parentsFirst } from './model';
import { addBones, deleteBones, snapConnected, spaceOf, updateBones } from './edit';
import { readArmature } from './file';
import { envelopeWeights, normalizeWeights, remapWeights, repairWeights } from './weights';

const near = (a: ArrayLike<number>, b: readonly number[], digits = 9) => b.forEach((v, i) => expect(a[i]).toBeCloseTo(v, digits));
const bone = (id: string, parentId: string | null, position: Vec3, extra: Partial<Bone> = {}): Bone => ({ id, name: id, parentId, position, rotation: [0, 0, 0], length: 1, ...extra });
const ends = (armature: Armature, id: string, pose = armature.pose) => {
  const i = armature.bones.findIndex((b) => b.id === id);
  return boneEnds(poseMatrices(armature, pose).subarray(i * MAT, i * MAT + MAT), armature.bones[i]);
};
const t = (position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): Transform => ({ position, rotation, scale });

/** A -> B -> C stacked along +Y, each 1 m long, B and C connected. */
const chain = (pose?: Armature['pose']): Armature => ({
  bones: [bone('A', null, [0, 0, 0]), bone('B', 'A', [0, 1, 0], { connected: true }), bone('C', 'B', [0, 2, 0], { connected: true })],
  ...(pose ? { pose } : {}),
});

describe('bone matrices', () => {
  it('the rest pose is the rest matrices, and skin matrices are identities', () => {
    const armature: Armature = { bones: [bone('A', null, [1, 2, 3], { rotation: [10, 20, 30] }), bone('B', 'A', [1, 3, 3], { rotation: [10, 50, 30] })] };
    near(poseMatrices(armature), Array.from(restMatrices(armature)));
    const skins = skinMatrices(armature);
    for (let i = 0; i < 2; i++) near(skins.subarray(i * MAT, i * MAT + MAT), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(isRestArmature(armature)).toBe(true);
    expect(isRestArmature({ ...armature, pose: { A: { rotation: [0, 0, 0] } } })).toBe(true);
    expect(isRestArmature({ ...armature, pose: { A: { rotation: [0, 0, 1] } } })).toBe(false);
  });

  it('turns a chain about the posed parent: children follow in the parent\'s frame', () => {
    // A turned 90 degrees about Z: B and C swing from +Y to -X.
    const armature = chain({ A: { rotation: [0, 0, 90] } });
    near(ends(armature, 'A').tail, [-1, 0, 0]);
    near(ends(armature, 'B').head, [-1, 0, 0]);
    near(ends(armature, 'C').tail, [-3, 0, 0]);
    // The head of a connected bone stays on the tail of its parent in any pose.
    near(ends(armature, 'B').head, ends(armature, 'A').tail);
    near(ends(armature, 'C').head, ends(armature, 'B').tail);
  });

  it('pose offsets are in the bone\'s own frame, and add up along the chain', () => {
    const armature = chain({ A: { rotation: [0, 0, 90] }, B: { rotation: [0, 0, 90] } });
    // B points along -X by A, and turns 90 degrees more about its own head: along -Y.
    near(ends(armature, 'B').head, [-1, 0, 0]);
    near(ends(armature, 'B').tail, [-1, -1, 0]);
    near(ends(armature, 'C').head, [-1, -1, 0]);
    // A bone's position offset runs along its own axes: B is turned to -X, so its local +Y is -X.
    const moved = chain({ A: { rotation: [0, 0, 90] }, B: { position: [0, 0.5, 0] } });
    near(ends(moved, 'B').head, [-1.5, 0, 0]);
    // Scale along the bone's own Y makes it longer.
    near(ends(chain({ A: { scale: [1, 2, 1] } }), 'A').tail, [0, 2, 0]);
  });

  it('does not need the parents to come first in a meaningful way: a parent that is listed later makes a root', () => {
    const armature: Armature = { bones: [bone('B', 'A', [0, 1, 0]), bone('A', null, [0, 0, 0])], pose: { A: { rotation: [0, 0, 90] } } };
    near(ends(armature, 'B').head, [0, 1, 0]);
    expect(parentsFirst(armature.bones).map((b) => b.id)).toEqual(['A', 'B']);
  });

  it('inverts affine matrices', () => {
    const m = transformMatrix(t([1, 2, 3], [20, 30, 40], [2, 3, 4]));
    const inverse = invert(m)!;
    const identity = new Matrix4().fromArray(rowToColumns(m)).multiply(new Matrix4().fromArray(rowToColumns(inverse)));
    near(identity.elements, new Matrix4().elements);
    expect(invert([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])).toBeNull();
  });
});

/** three's matrices are column-major 4x4; ours are row-major 3x4. */
const rowToColumns = (m: ArrayLike<number>): number[] => [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, m[3], m[7], m[11], 1];

describe('head, tail and roll', () => {
  it('a bone from head and tail points along them, with and without roll, and reads back', () => {
    for (const [head, tail, roll] of [[[0, 0, 0], [0, 1, 0], 0], [[1, 2, 3], [4, 6, 3], 30], [[0, 0, 0], [0, -2, 0], 0], [[0, 0, 0], [1, 0, 0], -45], [[0, 1, 0], [0.2, 1.1, -0.7], 120]] as [Vec3, Vec3, number][]) {
      const turned = boneRotation(head, tail, roll);
      const b = { position: head, rotation: turned.rotation, length: turned.length };
      const read = headTailRoll(b);
      near(read.head, head, 6);
      near(read.tail, tail, 5);
      // A roll is the same angle modulo 360, and +-180 for a bone that points straight down.
      const diff = Math.abs(((read.roll - roll + 540) % 360) - 180);
      expect(Math.min(diff, Math.abs(diff - 180))).toBeLessThan(1e-4);
    }
    near(arcRotation([0, 1, 0]), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(() => boneRotation([0, 0, 0], [0, 0, 0], 0)).toThrow(/same place/);
  });

  it('world space takes the armature object\'s transform into account', () => {
    const space = spaceOf('world', t([10, 0, 0], [0, 90, 0]));
    const { armature, added } = addBones({ bones: [] }, [{ name: 'Root', head: [10, 0, 0], tail: [10, 1, 0] }, { name: 'Side', parent: 'Root', head: [10, 1, 0], tail: [10, 1, -2] }], space);
    near(added[0].position, [0, 0, 0], 6);
    // Turned 90 degrees about Y, the object's own +X is the world's -Z: a tail 2 m along world -Z is 2 m along armature +X.
    near(headTailRoll(added[1]).tail, [2, 1, 0], 5);
    near(ends(armature, armature.bones[1].id).tail, [2, 1, 0], 5);
  });
});

describe('editing bones', () => {
  it('connected bones follow the tail of their parent when it moves; deleting a bone hands its children to the grandparent', () => {
    const base = chain();
    const lengthened = updateBones(base, [{ bone: 'A', tail: [0, 1.5, 0] }], spaceOf('armature', t())).armature;
    near(lengthened.bones.find((b) => b.id === 'B')!.position, [0, 1.5, 0]);
    near(lengthened.bones.find((b) => b.id === 'C')!.position, [0, 2.5, 0]);
    const { armature, heir } = deleteBones(base, new Set(['B']));
    expect(armature.bones.map((b) => [b.id, b.parentId])).toEqual([['A', null], ['C', 'A']]);
    // C keeps its place, so it is not connected to A's tail any more.
    expect(armature.bones[1].connected).toBeUndefined();
    near(armature.bones[1].position, [0, 2, 0]);
    expect(heir('B')).toBe('A');
    expect(heir('A')).toBeNull();
    expect(snapConnected(base.bones)).toBe(base.bones);
  });

  it('refuses a parent below the bone and a taken name', () => {
    const space = spaceOf('armature', t());
    expect(() => updateBones(chain(), [{ bone: 'A', parent: 'C' }], space)).toThrow(/below/);
    expect(() => updateBones(chain(), [{ bone: 'A', name: 'B' }], space)).toThrow(/already has a bone named/);
  });
});

// ---------------------------------------------------------------------------------------------------------

/** A bound mesh at `transform` and its armature at `armatureTransform`. */
function rig(mesh: PolyMesh, armature: Armature, transform: Transform = t(), armatureTransform: Transform = t()): DocState {
  const object = (id: string, extra: Partial<SceneObject>): SceneObject => ({ id, name: id, visible: true, transform: t(), mesh: { positions: [], faces: [] }, modifiers: [], smooth: false, groupId: null, materialId: null, ...extra });
  return {
    ...emptyDocState,
    objects: {
      arm: object('arm', { armature, transform: armatureTransform }),
      body: object('body', { mesh, transform, skin: { armatureId: 'arm' } }),
    },
    order: ['arm', 'body'],
  };
}

/** Two bones, A at the origin and B above it, a vertex between them that each moves by half. */
const twoBones = (): Armature => ({ bones: [bone('A', null, [0, 0, 0]), bone('B', 'A', [0, 1, 0])], pose: { B: { rotation: [0, 0, 90] } } });
const tri = (positions: number[], weights: MeshWeights): PolyMesh => ({ positions, faces: [[0, 1, 2]], weights });
const weightsOf = (lists: number[][], bones = ['A', 'B']): MeshWeights => ({ bones, vertices: lists });

describe('skinning', () => {
  it('blends the bones by weight: a vertex moved half by a turned bone', () => {
    // B turns 90 degrees about its head (0, 1, 0): the vertex (1, 1, 0) goes to (0, 2, 0); half of it is (0.5, 1.5, 0).
    const mesh = tri([1, 1, 0, 1, 1, 0, 0, 0, 0], weightsOf([[0, 0.5, 1, 0.5], [1, 1], [0, 1]]));
    const posed = posedMesh(rig(mesh, twoBones()), 'body');
    near(posed.positions.slice(0, 3), [0.5, 1.5, 0]);
    near(posed.positions.slice(3, 6), [0, 2, 0]);
    near(posed.positions.slice(6, 9), [0, 0, 0]);
    expect(posed.faces).toBe(mesh.faces);
  });

  it('vertices without weights follow the armature object and stay where they are, also when it is moved', () => {
    const armature = twoBones();
    const mesh = tri([1, 1, 0, 3, 4, 5, 0, 0, 0], weightsOf([[1, 1], [], [0, 0.5]]));
    for (const armatureTransform of [t(), t([5, 1, -2], [10, 20, 30], [2, 2, 2])]) {
      const posed = posedMesh(rig(mesh, armature, t([1, 0, 0], [0, 45, 0]), armatureTransform), 'body');
      // The vertex without weights is untouched; the half-weighted one keeps the other half in place.
      near(posed.positions.slice(3, 6), [3, 4, 5]);
      expect(posed.positions.slice(6, 9)).toEqual([0, 0, 0]);
    }
  });

  it('matches the matrix product through both transforms (checked with three)', () => {
    const armature: Armature = { bones: [bone('A', null, [0, 0, 0]), bone('B', 'A', [0, 1, 0], { rotation: [0, 30, 0] })], pose: { A: { rotation: [10, 20, 30], position: [0.1, 0, 0] }, B: { rotation: [0, 0, 70], scale: [1, 1.5, 1] } } };
    const points = [0.3, 0.7, 0.1, -0.5, 1.4, 0.8, 0.2, 2, -0.3];
    const weights = weightsOf([[0, 0.3, 1, 0.7], [1, 1], [0, 0.6, 1, 0.2]]);
    const transform = t([2, -1, 0.5], [15, 25, 35], [1.2, 0.8, 1]);
    const armatureTransform = t([-1, 2, 3], [-30, 40, 5], [1.5, 1.5, 1.5]);
    const posed = posedMesh(rig(tri(points, weights), armature, transform, armatureTransform), 'body').positions;

    const three = (m: Transform) => new Matrix4().fromArray(rowToColumns(transformMatrix(m)));
    const A = three(armatureTransform);
    const M = three(transform);
    const skins = skinMatrices(armature);
    const bone4 = (i: number) => new Matrix4().fromArray(rowToColumns(skins.subarray(i * MAT, i * MAT + MAT)));
    const toArmature = A.clone().invert().multiply(M);
    const back = M.clone().invert().multiply(A);
    for (let v = 0; v < 3; v++) {
      const p = new Vector3(points[v * 3], points[v * 3 + 1], points[v * 3 + 2]);
      const sum = new Vector3();
      let used = 0;
      for (let k = 0; k < weights.vertices[v].length; k += 2) {
        const w = weights.vertices[v][k + 1];
        sum.add(p.clone().applyMatrix4(toArmature).applyMatrix4(bone4(weights.vertices[v][k])).applyMatrix4(back).multiplyScalar(w));
        used += w;
      }
      // The weight that is missing from 1 stays with the armature object.
      sum.add(p.clone().multiplyScalar(1 - used));
      near(posed.slice(v * 3, v * 3 + 3), sum.toArray(), 9);
    }
  });

  it('is the rest mesh itself when nothing deforms it, and cached per pose', () => {
    const mesh = tri([0, 0, 0, 1, 0, 0, 0, 1, 0], weightsOf([[0, 1], [1, 1], []]));
    const rest = rig(mesh, { bones: twoBones().bones });
    expect(posedMesh(rest, 'body')).toBe(mesh);
    const posed = rig(mesh, twoBones());
    expect(posedMesh(posed, 'body')).toBe(posedMesh(posed, 'body'));
    // A new state with the same objects gives the same mesh object; a changed pose a new one.
    expect(posedMesh({ ...posed }, 'body')).toBe(posedMesh(posed, 'body'));
    const other = rig(mesh, { ...twoBones(), pose: { B: { rotation: [0, 0, 45] } } });
    expect(posedMesh(other, 'body')).not.toBe(posedMesh(posed, 'body'));
    // Disabled, or an armature that is gone, or weights that do not fit the mesh: the rest mesh.
    expect(posedMesh({ ...posed, objects: { ...posed.objects, body: { ...posed.objects.body, skin: { armatureId: 'arm', enabled: false } } } }, 'body')).toBe(mesh);
    expect(posedMesh({ ...posed, objects: { ...posed.objects, body: { ...posed.objects.body, skin: { armatureId: 'nope' } } } }, 'body')).toBe(mesh);
    const stale = { ...mesh, weights: weightsOf([[0, 1]]) };
    expect(posedMesh(rig(stale, twoBones()), 'body')).toBe(stale);
  });

  it('ignores weights of bones that are not in the armature and a zero scale of the objects', () => {
    const mesh = tri([1, 1, 0, 0, 0, 0, 0, 0, 0], weightsOf([[0, 1], [], []], ['gone', 'B']));
    expect(posedMesh(rig(mesh, twoBones()), 'body').positions.slice(0, 3)).toEqual([1, 1, 0]);
    const flat = rig(tri([1, 1, 0, 0, 0, 0, 0, 0, 0], weightsOf([[1, 1], [], []])), twoBones(), t([0, 0, 0], [0, 0, 0], [0, 1, 1]));
    expect(skin(flat.objects.body.mesh, flat.objects.body.transform, flat.objects.arm as never)).toBe(flat.objects.body.mesh);
  });
});

describe('weights', () => {
  it('normalise cuts to four, sorts and drops unused bones', () => {
    const w = weightsOf([[0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6], [5, 1], []], ['a', 'b', 'c', 'd', 'e', 'f']);
    const { weights, changed } = normalizeWeights(w);
    expect(changed).toBe(1);
    // The four strongest, f e d c, which are the bones 3 2 1 0 of what is left.
    expect(weights.vertices[0].filter((_, i) => i % 2 === 0)).toEqual([3, 2, 1, 0]);
    expect(weights.vertices[0].filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    // Bones a and b are used by nobody now.
    expect(weights.bones).toEqual(['c', 'd', 'e', 'f']);
    expect(normalizeWeights(weights).changed).toBe(0);
  });

  it('remapping moves the weight of a gone bone to its heir, or drops it and renormalises', () => {
    const w = weightsOf([[0, 0.25, 1, 0.75], [1, 1]]);
    const moved = remapWeights(w, (id) => (id === 'B' ? null : id), () => 'A');
    expect(moved.bones).toEqual(['A']);
    expect(moved.vertices).toEqual([[0, 1], [0, 1]]);
    const dropped = remapWeights(w, (id) => (id === 'B' ? null : id));
    expect(dropped.vertices[0]).toEqual([0, 1]);
    expect(dropped.vertices[1]).toEqual([]);
    expect(remapWeights(w, (id) => id)).toBe(w);
  });

  it('repairs untrusted lists', () => {
    expect(repairWeights(['A', 'B'], [[0, 0.5, 7, 0.5], 'x', [1, -1], [1, 2, 0, 2]], 4)).toEqual({ bones: ['A', 'B'], vertices: [[0, 1], [], [], [0, 0.5, 1, 0.5]] });
    expect(repairWeights(['A'], [[]], 2)).toBeUndefined();
    expect(repairWeights('A', [], 0)).toBeUndefined();
  });

  it('envelope weights follow the nearest bones', () => {
    const armature: Armature = { bones: [bone('A', null, [0, 0, 0]), bone('B', 'A', [0, 1, 0]), bone('H', 'A', [5, 0, 0], { deform: false })] };
    const { bones, vertices } = envelopeWeights(armature, [0, 0.1, 0, 0, 1.9, 0, 0, 1, 0]);
    expect(bones).toEqual(['A', 'B']);
    expect(vertices[0][0]).toBe(0);
    expect(vertices[1][0]).toBe(1);
    // Between the two bones both move it, the strongest first.
    expect(vertices[2].length).toBe(4);
    for (const list of vertices) expect(list.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });
});

// ---------------------------------------------------------------------------------------------------------

function docWith(state: DocState): Doc {
  return { id: 'd', name: 'Test', state, past: [], future: [], pastSteps: [], futureSteps: [], dirty: false, step: { command: 'x', time: 0 } } as unknown as Doc;
}

describe('the project file', () => {
  const armature: Armature = { bones: [bone('A', null, [0, 0, 0]), bone('B', 'A', [0, 1, 0], { connected: true, deform: false })], pose: { B: { rotation: [0, 0, 30] } } };
  const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], faces: [[0, 1, 2], [1, 3, 2]], weights: weightsOf([[0, 1], [1, 0.75, 0, 0.25], [1, 1], []]) } satisfies PolyMesh;

  it.each([false, true])('writes and reads armature, pose, skin, weights and parentBone (compact: %s)', (compact) => {
    const state = rig(mesh, armature);
    const withBone: DocState = { ...state, objects: { ...state.objects, body: { ...state.objects.body, parentId: 'arm', parentBone: 'A' } } };
    const text = serializeProject(docWith(withBone), { compact });
    const loaded = parseProject(text).state.objects;
    expect(loaded.arm.armature).toEqual(armature);
    expect(loaded.body.skin).toEqual({ armatureId: 'arm' });
    expect(loaded.body.parentBone).toBe('A');
    expect(loaded.body.mesh.weights?.bones).toEqual(['A', 'B']);
    loaded.body.mesh.weights!.vertices.forEach((list, v) => near(list, mesh.weights.vertices[v], 6));
    expect(JSON.parse(text).objects[1].mesh.w !== undefined).toBe(compact);
  });

  it('a file without rig fields is written as before', () => {
    const plain = serializeProject(docWith({ ...emptyDocState, objects: { a: { ...rig(mesh, armature).objects.body, skin: undefined, mesh: { positions: mesh.positions, faces: mesh.faces } } }, order: ['a'] }), { compact: true });
    expect(plain).not.toContain('"w"');
    expect(plain).not.toContain('armature');
    expect(plain).not.toContain('skin');
  });

  /** The project text with `change` applied to its second object. */
  const edited = (compact: boolean, change: (object: Record<string, any>) => void): string => {
    const json = JSON.parse(serializeProject(docWith(rig(mesh, armature)), { compact }));
    change(json.objects[1]);
    return JSON.stringify(json);
  };

  it('never rejects a file for bad weights: a wrong length is dropped, indices out of range are removed', () => {
    const compactBad = (change: (w: Record<string, any>) => void) => edited(true, (o) => change(o.mesh.w));
    // Counts for the wrong number of vertices.
    expect(parseProject(compactBad((w) => (w.n = bytesToBase64(Uint8Array.from([1, 1]))))).state.objects.body.mesh.weights).toBeUndefined();
    // Not base64 at all, or missing parts.
    expect(parseProject(compactBad((w) => (w.i = '***'))).state.objects.body.mesh.weights).toBeUndefined();
    expect(parseProject(compactBad((w) => delete w.w)).state.objects.body.mesh.weights).toBeUndefined();
    expect(parseProject(edited(true, (o) => (o.mesh.w = 5))).state.objects.body.mesh.weights).toBeUndefined();
    // One bone name is cut from the list: indices that point past it go, the vertex is normalised again.
    const cut = parseProject(compactBad((w) => (w.b = ['A']))).state;
    expect(cut.objects.body.mesh.weights?.vertices).toEqual([[0, 1], [0, 1], [], []]);
    // Plain form: the same repair.
    const plain = parseProject(edited(false, (o) => (o.mesh.weights = { bones: ['A', 'B'], vertices: [[0, 1], [0, 1, 9, 1], 'x', [1, 1]] }))).state.objects.body.mesh.weights;
    expect(plain?.vertices).toEqual([[0, 1], [0, 1], [], [1, 1]]);
    expect(parseProject(edited(false, (o) => (o.mesh.weights = { bones: ['A'], vertices: [[0, 1]] }))).state.objects.body.mesh.weights).toBeUndefined();
    expect(parseProject(edited(false, (o) => (o.mesh.weights = 'nonsense'))).state.objects.body.mesh.weights).toBeUndefined();
  });

  it('drops references that do not hold and leaves the objects where they are', () => {
    const state = parseProject(
      edited(false, (o) => {
        o.skin = { armatureId: 'missing' };
        o.parentBone = 'A';
      }),
    ).state;
    expect(state.objects.body.skin).toBeUndefined();
    expect(state.objects.body.parentBone).toBeUndefined();
    expect(state.objects.body.mesh.weights).toBeUndefined();
    expect(state.objects.body.transform).toEqual(t());
    // A bone that is not there, a parent that is not an armature, a skin that points to a mesh.
    const odd = parseProject(
      edited(false, (o) => {
        o.parentId = 'arm';
        o.parentBone = 'nope';
      }),
    ).state;
    expect(odd.objects.body.parentId).toBe('arm');
    expect(odd.objects.body.parentBone).toBeUndefined();
    const toMesh = parseProject(
      edited(false, (o) => {
        o.skin = { armatureId: 'body' };
      }),
    ).state;
    expect(toMesh.objects.body.skin).toBeUndefined();
  });

  it('repairs a damaged armature', () => {
    const repaired = readArmature({
      bones: [
        { id: 'B', name: 'Arm', parentId: 'A', position: [0, 1, 0], rotation: [0, 0, 0], length: 1, connected: true },
        { id: 'A', name: 'Arm', parentId: 'ghost', position: [0, 0, 0], rotation: 'x', length: -1 },
        { id: 'A', name: 'Twin' },
        { name: 'No id' },
        { id: 'C', name: 'Loop', parentId: 'C', connected: true, position: [NaN, 0, 0] },
      ],
      pose: { A: { rotation: [0, 0, 5], scale: 'x' }, ghost: { rotation: [1, 1, 1] }, B: 7 },
    })!;
    expect(repaired.bones.map((b) => [b.id, b.parentId, b.name])).toEqual([['A', null, 'Arm.001'], ['B', 'A', 'Arm'], ['C', null, 'Loop']]);
    expect(repaired.bones[0].length).toBe(0.1);
    expect(repaired.bones[2].connected).toBeUndefined();
    expect(repaired.pose).toEqual({ A: { rotation: [0, 0, 5] } });
    expect(readArmature('x')).toBeUndefined();
    expect(readArmature({})).toBeUndefined();
  });

  it('drops bones whose id has a control character, with their pose, children and root', () => {
    const repaired = readArmature({
      bones: [
        { id: 'A', name: 'Root', parentId: null },
        { id: 'B\n', name: 'Bad newline', parentId: 'A' },
        { id: 'C', name: 'Child', parentId: 'B\n', connected: true },
        { id: 'D\u0000', name: 'Bad nul' },
        { id: 'E\u007f', name: 'Bad del' },
        { id: 'F\u0085', name: 'Bad C1' },
        { id: `G${String.fromCharCode(0x2028)}`, name: 'Bad line separator' },
        { id: `H${String.fromCharCode(0x202e)}`, name: 'Bad bidi override' },
        { id: `${String.fromCharCode(0xfeff)}I`, name: 'Bad BOM' },
        { id: 'Ünï ok', name: 'Fine', parentId: 'A' },
      ],
      pose: { 'B\n': { rotation: [0, 0, 5] }, A: { rotation: [0, 0, 1] } },
      rootBone: 'D\u0000',
    })!;
    expect(repaired.bones.map((b) => [b.id, b.parentId])).toEqual([['A', null], ['C', null], ['Ünï ok', 'A']]);
    expect(repaired.bones[1].connected).toBeUndefined();
    expect(repaired.pose).toEqual({ A: { rotation: [0, 0, 1] } });
    expect(repaired.rootBone).toBeUndefined();
  });

  it.each([false, true])('loading a project with a control-character bone id leaves no dangling reference (compact: %s)', (compact) => {
    const state = rig(mesh, armature);
    const withBone: DocState = { ...state, objects: { ...state.objects, body: { ...state.objects.body, parentId: 'arm', parentBone: 'B' } } };
    // Bone B becomes "B\n" everywhere it is mentioned: bone list, parentId, pose, weights, parentBone.
    const text = serializeProject(docWith(withBone), { compact }).replaceAll('"B"', '"B\\n"');
    expect(text).toContain('B\\n');
    const loaded = parseProject(text).state.objects;
    expect(loaded.arm.armature!.bones.map((b) => b.id)).toEqual(['A']);
    expect(loaded.arm.armature!.pose).toBeUndefined();
    expect(loaded.body.parentBone).toBeUndefined();
    expect(loaded.body.mesh.weights?.bones.some((b) => /\n/.test(b))).not.toBe(true);
    expect(JSON.stringify(loaded)).not.toContain('B\\n');
  });

  it('a Minecraft document drops all rig data', () => {
    const state = rig(mesh, armature);
    const json = JSON.parse(serializeProject(docWith(state), { compact: false }));
    json.documentFormat = 'minecraft_java';
    json.objects[1].parentId = 'arm';
    json.objects[1].parentBone = 'A';
    const loaded = parseProject(JSON.stringify(json)).state.objects;
    for (const obj of Object.values(loaded)) {
      expect(obj.armature).toBeUndefined();
      expect(obj.skin).toBeUndefined();
      expect(obj.parentBone).toBeUndefined();
      expect(obj.mesh.weights).toBeUndefined();
    }
  });
});

describe('review fixes', () => {
  it('world values on a stretched or mirrored armature object end up where they were given', () => {
    for (const scale of [[1, 2, 1], [-1, 1, 1], [2, 2, 2]] as Vec3[]) {
      const transform = t([1, 0, 0], [0, 30, 0], scale);
      const space = spaceOf('world', transform);
      const world = (p: Vec3) => transformPointOf(transform, p);
      const head: Vec3 = [1, 0, 0];
      const tail: Vec3 = world([0.5, 1, 0.2]);
      const { armature, added } = addBones({ bones: [] }, [{ name: 'B', head: world([0, 0, 0]), tail }], space);
      near(world(added[0].position), world([0, 0, 0]), 6);
      // The tail of the stored bone, taken back out to the world, is the tail that was given.
      near(world(headTailRoll(added[0]).tail), tail, 4);
      expect(armature.bones).toHaveLength(1);
      void head;
    }
    // A world rotation is ambiguous on such an armature and refused; on a uniform one it is taken as it is.
    expect(() => addBones({ bones: [] }, [{ name: 'B', head: [0, 0, 0], rotation: [0, 0, 30], length: 1 }], spaceOf('world', t([0, 0, 0], [0, 0, 0], [1, 2, 1])))).toThrow(/ambiguous/);
    const uniform = addBones({ bones: [] }, [{ name: 'B', head: [0, 0, 0], rotation: [0, 0, 0], length: 2 }], spaceOf('world', t([0, 0, 0], [0, 0, 0], [2, 2, 2]))).added[0];
    expect(uniform.length).toBeCloseTo(1, 6);
  });

  it('bones that do not deform move nothing', () => {
    const armature: Armature = { bones: [bone('A', null, [0, 0, 0], { deform: false }), bone('B', 'A', [0, 1, 0])], pose: { A: { rotation: [0, 0, 90] } } };
    const mesh = tri([1, 1, 0, 1, 1, 0, 0, 0, 0], weightsOf([[0, 1], [1, 1], []]));
    const posed = posedMesh(rig(mesh, armature), 'body').positions;
    expect(posed.slice(0, 3)).toEqual([1, 1, 0]);
    // B is a child of the posed A and does move.
    expect(posed[3]).not.toBeCloseTo(1, 3);
    // Weights of a deleted bone go to the nearest ancestor that deforms.
    const chain3: Armature = { bones: [bone('A', null, [0, 0, 0]), bone('H', 'A', [0, 1, 0], { deform: false }), bone('B', 'H', [0, 2, 0])] };
    expect(deleteBones(chain3, new Set(['B'])).weightHeir('B')).toBe('A');
    expect(deleteBones(chain3, new Set(['B'])).heir('B')).toBe('H');
  });

  it('keeps the same posed mesh while mesh and armature move together', () => {
    const mesh = tri([1, 1, 0, 1, 1, 0, 0, 0, 0], weightsOf([[1, 1], [0, 1], []]));
    const armature = twoBones();
    const a = rig(mesh, armature, t([1, 2, 3], [10, 20, 30]), t([1, 2, 3], [10, 20, 30]));
    const b = rig(mesh, armature, t([5, 0, 0], [0, 0, 0]), t([5, 0, 0], [0, 0, 0]));
    const first = posedMesh(a, 'body');
    // Same relative place, other transforms: the cache hit gives the same object. Moving only one of them gives another.
    expect(posedMesh(b, 'body')).toBe(first);
    const moved = rig(mesh, armature, t([1, 2, 3], [10, 20, 30]), t([4, 2, 3], [10, 20, 30]));
    expect(posedMesh(moved, 'body')).not.toBe(first);
  });

  it('a bone listed twice in the weights is one bone', () => {
    expect(repairWeights(['A', 'B', 'A'], [[0, 0.5, 2, 0.25, 1, 0.25]], 1)).toEqual({ bones: ['A', 'B'], vertices: [[0, 0.75, 1, 0.25]] });
  });
});

function transformPointOf(transform: Transform, p: Vec3): Vec3 {
  const m = transformMatrix(transform);
  return [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];
}
