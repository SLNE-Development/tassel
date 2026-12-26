// Mesh objects from data, many at a time: the shared path of scene.add_meshes, scene.upsert_mesh, group.sync
// and the bulk helper of scripts. Everything is applied as ONE state update. DOM-free.
import { z } from 'zod';
import { shadingFields, withoutShadingFields } from '../mesh/normals';
import { resolveGroupId, resolveMaterialId } from '../refs';
import { newId } from '../state';
import type { DocState, PolyMesh, SceneObject, Vec3 } from '../types';
import { contentHash, type ObjectContent } from './hash';

const num = z.number().finite();
const vec3 = z.tuple([num, num, num]);
const MAX_ELEMENTS = 2_000_000;

export const metaSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

/** The parameters of scene.add_mesh, as one object of a list. */
export const meshSpecShape = {
  name: z.string().min(1).optional(),
  positions: z
    .union([z.array(num).max(MAX_ELEMENTS * 3), z.array(vec3).max(MAX_ELEMENTS)])
    .describe('Vertex positions in local space: flat [x, y, z, x, y, z, ...] or [[x, y, z], ...].'),
  faces: z.array(z.array(z.number().int().nonnegative())).max(MAX_ELEMENTS).describe('Per face the indices of its vertices, counter-clockwise seen from outside.'),
  uvs: z.array(z.array(num)).max(MAX_ELEMENTS).optional().describe('Per face a flat [u, v, u, v, ...] array, one pair per corner.'),
  position: vec3.default([0, 0, 0]),
  rotation: vec3.default([0, 0, 0]).describe('Euler XYZ in degrees'),
  scale: z.union([num, vec3]).default([1, 1, 1]),
  groupId: z.string().nullable().default(null).describe('Group (id or name). Default: top level.'),
  materialId: z.string().nullable().default(null).describe('Material (id or name). Default: none.'),
  smooth: z.boolean().default(false),
  autoSmooth: num.min(0).max(180).optional().describe('Smooth shading only: faces meeting at a sharper angle (degrees, 0-180) keep their own normals, like edges marked sharp. Default: none.'),
  weightedNormals: z.boolean().optional().describe('Smooth shading only: weight each face by area times corner angle instead of area. Default: off.'),
  visible: z.boolean().default(true),
  meta: metaSchema.optional().describe('Free-form metadata, e.g. { kind: "building" } (used by scene_check and scene_query).'),
};

export const meshSpecSchema = z.object(meshSpecShape);
export type MeshSpec = z.infer<typeof meshSpecSchema>;

/** Turns a spec's mesh data into a PolyMesh, or throws `Invalid mesh <where>: ...`. */
export function meshOfSpec(spec: Pick<MeshSpec, 'positions' | 'faces' | 'uvs'>, where = ''): PolyMesh {
  const fail = (message: string): never => {
    throw new Error(`Invalid mesh${where}: ${message}`);
  };
  const positions = (spec.positions.length > 0 && typeof spec.positions[0] !== 'number' ? (spec.positions as Vec3[]).flat() : spec.positions) as number[];
  if (positions.length % 3 !== 0) fail('positions length must be a multiple of 3');
  const count = positions.length / 3;
  if (count > MAX_ELEMENTS) fail(`at most ${MAX_ELEMENTS} vertices are allowed`);
  if (count < 3 || spec.faces.length === 0) fail('at least 3 vertices and one face are needed');
  spec.faces.forEach((face, f) => {
    for (const i of face) if (i >= count) fail(`face ${f} references vertex ${i}, but there are only ${count}`);
    if (new Set(face).size < 3) fail(`face ${f} [${face.slice(0, 8).join(', ')}] needs at least 3 different vertices`);
  });
  if (spec.uvs) {
    if (spec.uvs.length !== spec.faces.length) fail('uvs must have one entry per face');
    spec.uvs.forEach((uv, f) => {
      if (uv.length !== spec.faces[f].length * 2) fail(`uvs[${f}] must hold two numbers per corner of face ${f}`);
    });
  }
  return spec.uvs ? { positions, faces: spec.faces, uvs: spec.uvs } : { positions, faces: spec.faces };
}

const toVec3 = (s: number | Vec3): Vec3 => (typeof s === 'number' ? [s, s, s] : s);

/** Memoised group / material lookups: a list of 6,000 objects names the same few groups again and again. */
export function refResolver(state: DocState) {
  const groups = new Map<string, string>();
  const materials = new Map<string, string>();
  return {
    group(ref: string | null): string | null {
      if (ref === null) return null;
      let id = groups.get(ref);
      if (id === undefined) groups.set(ref, (id = resolveGroupId(state, ref)));
      return id;
    },
    material(ref: string | null): string | null {
      if (ref === null) return null;
      let id = materials.get(ref);
      if (id === undefined) materials.set(ref, (id = resolveMaterialId(state, ref)));
      return id;
    },
  };
}

/** `base`, or `base.001`, `base.002`, ... - the first that is not in `taken` (which it is added to). */
export function takeName(taken: Set<string>, base: string): string {
  let name = base;
  if (taken.has(name)) {
    const stem = base.replace(/\.\d{3}$/, '');
    for (let i = 1; ; i++) {
      name = `${stem}.${String(i).padStart(3, '0')}`;
      if (!taken.has(name)) break;
    }
  }
  taken.add(name);
  return name;
}

/** A spec with its group and material resolved to ids: what the object will hold. */
export interface ResolvedSpec {
  spec: MeshSpec;
  mesh: PolyMesh;
  groupId: string | null;
  materialId: string | null;
  scale: Vec3;
}

export function resolveSpec(spec: MeshSpec, refs: ReturnType<typeof refResolver>, where = ''): ResolvedSpec {
  return { spec, mesh: meshOfSpec(spec, where), groupId: refs.group(spec.groupId), materialId: refs.material(spec.materialId), scale: toVec3(spec.scale) };
}

/** The content (for hashing) of a resolved spec under a given name. */
export function specContent(r: ResolvedSpec, name: string): ObjectContent {
  return {
    name,
    positions: r.mesh.positions,
    faces: r.mesh.faces,
    uvs: r.mesh.uvs,
    seams: r.mesh.seams,
    sharp: r.mesh.sharp,
    position: r.spec.position,
    rotation: r.spec.rotation,
    scale: r.scale,
    groupId: r.groupId,
    materialId: r.materialId,
    smooth: r.spec.smooth,
    autoSmooth: r.spec.autoSmooth,
    weightedNormals: r.spec.weightedNormals,
    visible: r.spec.visible,
    meta: r.spec.meta,
  };
}

export const specHash = (r: ResolvedSpec, name: string) => contentHash(specContent(r, name));

/** A new object (fresh id) from a resolved spec. */
export function objectOfSpec(r: ResolvedSpec, name: string, id = newId()): SceneObject {
  return {
    id,
    name,
    visible: r.spec.visible,
    transform: { position: r.spec.position, rotation: r.spec.rotation, scale: r.scale },
    mesh: r.mesh,
    modifiers: [],
    smooth: r.spec.smooth,
    ...shadingFields(r.spec),
    groupId: r.groupId,
    materialId: r.materialId,
    ...(r.spec.meta && Object.keys(r.spec.meta).length > 0 ? { meta: r.spec.meta } : {}),
  };
}

/**
 * The existing object with everything a spec decides replaced; id, modifiers and animation stay. A placed asset
 * loses its asset reference (the spec supplies the whole mesh), an empty becomes an ordinary object; an instance set is refused.
 */
export function replacedBySpec(obj: SceneObject, r: ResolvedSpec): SceneObject {
  if (obj.instances) throw new Error(`"${obj.name}" is an instance set: replacing it with a mesh would throw away its instances. Use another name, or delete the set first.`);
  // The spec decides the shading too, so an angle or weighting of the old object does not stay behind.
  const { meta: _old, asset: _asset, empty, ...rest } = withoutShadingFields(obj);
  return {
    ...rest,
    ...(empty && r.mesh.faces.length === 0 ? { empty } : {}),
    visible: r.spec.visible,
    transform: { position: r.spec.position, rotation: r.spec.rotation, scale: r.scale },
    mesh: r.mesh,
    smooth: r.spec.smooth,
    ...shadingFields(r.spec),
    groupId: r.groupId,
    materialId: r.materialId,
    ...(r.spec.meta && Object.keys(r.spec.meta).length > 0 ? { meta: r.spec.meta } : {}),
  };
}

/**
 * Adds many mesh objects in one go: one new state, names made unique once against a set (not per object),
 * nothing selected unless `select`. Throws before changing anything if any spec is invalid.
 */
export function addMeshes(state: DocState, specs: readonly MeshSpec[], options: { select?: boolean; defaultName?: string } = {}): { state: DocState; objects: SceneObject[] } {
  const refs = refResolver(state);
  const resolved = specs.map((spec, i) => resolveSpec(spec, refs, ` (item ${i})`));
  const taken = new Set<string>();
  for (const id of state.order) taken.add(state.objects[id].name);
  const objects = resolved.map((r) => objectOfSpec(r, takeName(taken, r.spec.name ?? options.defaultName ?? 'Netz')));
  if (objects.length === 0) return { state, objects };
  const all = { ...state.objects };
  for (const obj of objects) all[obj.id] = obj;
  const ids = objects.map((o) => o.id);
  const next: DocState = {
    ...state,
    objects: all,
    order: [...state.order, ...ids],
    ...(options.select ? { selection: ids, activeId: ids.at(-1) ?? null, edit: null } : {}),
  };
  return { state: next, objects };
}
