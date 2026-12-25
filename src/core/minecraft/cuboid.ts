// Cuboid elements (see `Cuboid` in types.ts): their derived polygon mesh and pure editing helpers.
import { isMinecraft } from '../formats';
import { cuboidFaces } from '../types';
import type { Cuboid, CuboidFace, CuboidFaceName, DocState, JavaModelSettings, PolyMesh, SceneObject, Texture, Vec3 } from '../types';
import { PX, addVec, tidy, worldToModel } from './space';
import { particleTexture, textureNames, variablePath, variableTexture } from './textures';

export const DEFAULT_UV_SIZE: readonly [number, number] = [16, 16];

export type Uv = readonly [number, number, number, number];

/** The UV size of a document (its texture_size), [16, 16] for documents without Java settings. */
export function uvSize(state: Pick<DocState, 'java'>): readonly [number, number] {
  return state.java?.textureSize ?? DEFAULT_UV_SIZE;
}

export function blankFace(uv: Uv = [0, 0, 16, 16], texture: string | null = null): CuboidFace {
  return { enabled: true, texture, uv, rotation: 0, tintIndex: null, cullface: null };
}

/**
 * The face with another texture. The variable it referred to belongs to the old one, so it is dropped unless it
 * comes along (copying a face).
 */
export function withFaceTexture(face: CuboidFace, texture: string | null, variable?: string): CuboidFace {
  const { variable: _old, ...rest } = face;
  return { ...rest, texture, ...(variable !== undefined ? { variable } : {}) };
}

/** Width and height in px of a face of a box of the given size (as its texture sees it). */
export function faceDimensions(size: Readonly<Vec3>, face: CuboidFaceName): [number, number] {
  switch (face) {
    case 'north':
    case 'south':
      return [size[0], size[1]];
    case 'east':
    case 'west':
      return [size[2], size[1]];
    case 'up':
    case 'down':
      return [size[0], size[2]];
  }
}

export function cuboidSize(c: Pick<Cuboid, 'from' | 'to'>): Vec3 {
  return [Math.abs(c.to[0] - c.from[0]), Math.abs(c.to[1] - c.from[1]), Math.abs(c.to[2] - c.from[2])];
}

/**
 * Auto UV: every face's UV rectangle gets the face's size (1 model px = 1 UV unit, at most the UV size),
 * keeping its top-left corner where it is but moved back inside the UV area. Mirroring is kept.
 */
export function autoUv(cuboid: Cuboid, size: readonly [number, number] = DEFAULT_UV_SIZE, only?: readonly CuboidFaceName[]): Cuboid {
  const dims = cuboidSize(cuboid);
  const faces = { ...cuboid.faces };
  for (const name of only ?? cuboidFaces) {
    const face = faces[name];
    const [w0, h0] = faceDimensions(dims, name);
    // Faces turned by 90 or 270 degrees show the texture sideways.
    const [w, h] = face.rotation % 180 === 0 ? [w0, h0] : [h0, w0];
    const fw = Math.min(w, size[0]);
    const fh = Math.min(h, size[1]);
    const mirrorX = face.uv[2] < face.uv[0];
    const mirrorY = face.uv[3] < face.uv[1];
    const x = clamp(Math.min(face.uv[0], face.uv[2]), 0, size[0] - fw);
    const y = clamp(Math.min(face.uv[1], face.uv[3]), 0, size[1] - fh);
    const [x1, x2] = mirrorX ? [x + fw, x] : [x, x + fw];
    const [y1, y2] = mirrorY ? [y + fh, y] : [y, y + fh];
    faces[name] = { ...face, uv: [tidy(x1), tidy(y1), tidy(x2), tidy(y2)] };
  }
  return { ...cuboid, faces };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** A new cuboid between two local corners (px, relative to the origin) with auto UV from the top left. */
export function createCuboid(from: Readonly<Vec3>, to: Readonly<Vec3>, texture: string | null, size: readonly [number, number] = DEFAULT_UV_SIZE): Cuboid {
  const faces = Object.fromEntries(cuboidFaces.map((name) => [name, blankFace([0, 0, 0, 0], texture)])) as Record<CuboidFaceName, CuboidFace>;
  const box: Cuboid = {
    from: [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.min(from[2], to[2])],
    to: [Math.max(from[0], to[0]), Math.max(from[1], to[1]), Math.max(from[2], to[2])],
    inflate: 0,
    rescale: false,
    shade: true,
    lightEmission: 0,
    shadeDirectionOverride: null,
    locked: false,
    export: true,
    color: 0,
    faces,
  };
  return autoUv(box, size);
}

/**
 * Face corners as [top-left, top-right, bottom-right, bottom-left] of the face's texture, seen from outside.
 * Each entry picks min (0) or max (1) per axis. Conventions as in Minecraft: side faces have +Y up; the up
 * face has north (-Z) at the top of its texture and the down face south (+Z).
 */
const CORNERS: Record<CuboidFaceName, readonly (readonly [0 | 1, 0 | 1, 0 | 1])[]> = {
  north: [[1, 1, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]],
  south: [[0, 1, 1], [1, 1, 1], [1, 0, 1], [0, 0, 1]],
  east: [[1, 1, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1]],
  west: [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]],
  up: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
  down: [[0, 0, 1], [1, 0, 1], [1, 0, 0], [0, 0, 0]],
};

/** Index of the face in a cuboid's mesh: faces are always all six, in `cuboidFaces` order. */
export const meshFaceIndex = (face: CuboidFaceName): number => cuboidFaces.indexOf(face);

/** UV corners of a face as [TL, TR, BR, BL] of the face, after its rotation. In UV px (y down). */
export function faceUvCorners(face: CuboidFace): [number, number][] {
  const [x1, y1, x2, y2] = face.uv;
  const corners: [number, number][] = [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
  // Rotating the texture clockwise by 90 degrees puts its bottom-left corner on the face's top-left corner.
  const shift = face.rotation / 90;
  return corners.map((_, i) => corners[(i - shift + 4) % 4]);
}

/**
 * The cuboid as a polygon mesh in the object's local space (meters, origin = pivot): six quads in
 * `cuboidFaces` order (also disabled ones, which the viewport leaves out), inflate applied, with UVs
 * normalised by the document's UV size (v up).
 */
export function cuboidMesh(cuboid: Cuboid, size: readonly [number, number] = DEFAULT_UV_SIZE): PolyMesh {
  const lo = cuboid.from.map((v, i) => Math.min(v, cuboid.to[i]) - cuboid.inflate);
  const hi = cuboid.from.map((v, i) => Math.max(v, cuboid.to[i]) + cuboid.inflate);
  const positions: number[] = [];
  const faces: number[][] = [];
  const uvs: number[][] = [];
  for (const name of cuboidFaces) {
    const base = positions.length / 3;
    for (const pick of CORNERS[name]) positions.push(...pick.map((p, axis) => (p ? hi[axis] : lo[axis]) / PX));
    // TL, TR, BR, BL is clockwise seen from outside; the mesh wants counter-clockwise: TL, BL, BR, TR.
    const order = [0, 3, 2, 1];
    faces.push(order.map((i) => base + i));
    const uv = faceUvCorners(cuboid.faces[name]);
    uvs.push(order.flatMap((i) => [uv[i][0] / size[0], 1 - uv[i][1] / size[1]]));
  }
  return { positions, faces, uvs };
}

/** Model-space from / to / origin of a cuboid object, in px (inflate not applied). */
export function modelBox(obj: Pick<SceneObject, 'transform'> & { cuboid: Cuboid }): { from: Vec3; to: Vec3; origin: Vec3 } {
  const origin = worldToModel(obj.transform.position);
  return { from: addVec(origin, obj.cuboid.from).map(tidy) as Vec3, to: addVec(origin, obj.cuboid.to).map(tidy) as Vec3, origin };
}

/** Bakes a non-unit scale into the cuboid's size (around the origin); a cuboid always keeps scale 1. */
function withUnitScale(obj: SceneObject & { cuboid: Cuboid }): SceneObject & { cuboid: Cuboid } {
  const s = obj.transform.scale;
  if (s[0] === 1 && s[1] === 1 && s[2] === 1) return obj;
  const a = obj.cuboid.from.map((v, i) => tidy(v * s[i]));
  const b = obj.cuboid.to.map((v, i) => tidy(v * s[i]));
  return {
    ...obj,
    transform: { ...obj.transform, scale: [1, 1, 1] },
    cuboid: {
      ...obj.cuboid,
      from: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
      to: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
    },
  };
}

/** The mesh each cuboid was last derived into, per UV size; lets `syncCuboids` skip unchanged elements. */
const derived = new WeakMap<Cuboid, { size: readonly [number, number]; mesh: PolyMesh }>();

function meshFor(cuboid: Cuboid, size: readonly [number, number]): PolyMesh {
  const hit = derived.get(cuboid);
  if (hit && hit.size[0] === size[0] && hit.size[1] === size[1]) return hit.mesh;
  const mesh = cuboidMesh(cuboid, size);
  derived.set(cuboid, { size, mesh });
  return mesh;
}

/** A cuboid object brought in line with its cuboid: unit scale and the derived mesh. */
export function syncCuboidObject(obj: SceneObject, size: readonly [number, number]): SceneObject {
  if (!obj.cuboid) return obj;
  const scaled = withUnitScale(obj as SceneObject & { cuboid: Cuboid });
  const mesh = meshFor(scaled.cuboid, size);
  return scaled === obj && obj.mesh === mesh ? obj : { ...scaled, mesh, smooth: false, modifiers: [] };
}

/**
 * Keeps every cuboid element's mesh derived from its cuboid (and its scale at 1), and every texture variable
 * with one meaning, after a change from `before` to `after`. A face never moves to another texture here: a face
 * with a variable and no texture gets the variable's, and a variable that no longer leads to the face's texture
 * is dropped. Only objects that changed are looked at, unless the UV size, the textures or their variables changed.
 */
export function syncCuboids(before: DocState, after: DocState): DocState {
  const texturesChanged = before.textures !== after.textures;
  if (before.objects === after.objects && before.java === after.java && !texturesChanged) return after;
  const size = uvSize(after);
  let textures = texturesChanged && isMinecraft(after) ? withJavaRefs(after.textures, after.java?.textureRefs) : after.textures;
  let java = after.java;
  // Painting a face can matter too: the texture keyed "particle" may only be used by faces that say so.
  if (java && (texturesChanged || java !== before.java || Object.values(textures).some((t) => t.java?.key === 'particle'))) {
    ({ textures, java } = withUniqueVariables(textures, java, after.objects));
  }
  const variablesChanged = texturesChanged || textures !== after.textures || before.java?.particle !== java?.particle || before.java?.textureRefs !== java?.textureRefs;
  const all = variablesChanged || before.java?.textureSize !== java?.textureSize;
  const names = textureNames(textures, java?.particle);
  let objects: Record<string, SceneObject> | null = null;
  for (const [id, obj] of Object.entries(after.objects)) {
    if (!obj.cuboid || (!all && Object.hasOwn(before.objects, id) && before.objects[id] === obj)) continue;
    // A removed texture leaves the faces that showed it without one.
    const known = texturesChanged ? withKnownFaceTextures(withSharedNames(obj, before.textures, textures, java?.textureRefs), after.textures) : obj;
    const synced = syncCuboidObject(bindFaceVariables(known, names, java?.textureRefs), size);
    if (synced !== obj) (objects ??= { ...after.objects })[id] = synced;
  }
  return objects || java !== after.java || textures !== after.textures
    ? { ...after, ...(objects ? { objects } : {}), ...(java ? { java } : {}), textures }
    : after;
}

/**
 * For a command that gave the variable `name` another texture: the faces that use it, by name or through
 * references, follow. A face without a `variable` uses its texture's own, as it was in `before`.
 */
export function followName(before: DocState, after: DocState, name: string): DocState {
  const java = after.java;
  if (!java) return after;
  const refs = java.textureRefs ?? {};
  const keys = textureNames(after.textures);
  const names = textureNames(after.textures, particleTexture(after.textures, java));
  let objects: Record<string, SceneObject> | null = null;
  for (const [id, obj] of Object.entries(after.objects)) {
    if (!obj.cuboid) continue;
    let faces: Record<CuboidFaceName, CuboidFace> | null = null;
    for (const f of cuboidFaces) {
      const face = obj.cuboid.faces[f];
      if (face.texture === null) continue;
      const variable = face.variable ?? before.textures[face.texture]?.java?.key;
      if (variable === undefined || !variablePath(keys, refs, variable).includes(name)) continue;
      const target = variableTexture(names, refs, variable);
      if (target === undefined || target === face.texture) continue;
      const kept = face.variable ?? (after.textures[target].java!.key === variable ? undefined : variable);
      (faces ??= { ...obj.cuboid.faces })[f] = withFaceTexture(face, target, kept);
    }
    if (faces) (objects ??= { ...after.objects })[id] = { ...obj, cuboid: { ...obj.cuboid, faces } };
  }
  return objects ? { ...after, objects } : after;
}

/**
 * Faces about to lose a texture that had several names (aliases or references to it) name its own variable like
 * the others, so that removing it treats every name the same.
 */
function withSharedNames(obj: SceneObject, before: DocState['textures'], textures: DocState['textures'], refs: Readonly<Record<string, string>> = {}): SceneObject {
  const cuboid = obj.cuboid!;
  let faces: Record<CuboidFaceName, CuboidFace> | null = null;
  for (const f of cuboidFaces) {
    const { texture: id, variable } = cuboid.faces[f];
    if (variable !== undefined || id === null || Object.hasOwn(textures, id)) continue;
    const java = before[id]?.java;
    const names = textureNames(before);
    if (!java || !(java.aliases?.length || Object.keys(refs).some((name) => variablePath(names, refs, name).at(-1) === java.key))) continue;
    (faces ??= { ...cuboid.faces })[f] = withFaceTexture(cuboid.faces[f], id, java.key);
  }
  return faces ? { ...obj, cuboid: { ...cuboid, faces } } : obj;
}

/**
 * Textures and settings in which every variable has one meaning: a texture's variable wins over another's alias
 * and over a reference, the particle is what its reference leads to, and "particle" is only the variable of the
 * particle texture while no face was painted with it (such a face needs a variable children do not override).
 */
function withUniqueVariables(textures: DocState['textures'], java: JavaModelSettings, objects: DocState['objects']) {
  let next: Record<string, Texture> | null = null;
  const change = (texture: Texture, key: string, aliases: readonly string[]) => {
    const { aliases: _old, ...ref } = texture.java!;
    (next ??= { ...textures })[texture.id] = { ...texture, java: { ...ref, key, ...(aliases.length > 0 ? { aliases } : {}) } };
  };
  const taken = new Set(Object.values(textures).flatMap((t) => (t.java ? [t.java.key] : [])));
  for (const texture of Object.values(textures)) {
    if (!texture.java?.aliases) continue;
    const aliases = texture.java.aliases.filter((alias) => {
      if (alias === 'particle' || taken.has(alias)) return false;
      taken.add(alias);
      return true;
    });
    if (aliases.length !== texture.java.aliases.length) change(texture, texture.java.key, aliases);
  }
  const refs = { ...java.textureRefs };
  const shadowed = Object.keys(refs).filter((name) => name !== 'particle' && taken.has(name));
  for (const name of shadowed) delete refs[name];

  const particle = particleTexture(next ?? textures, { particle: java.particle, textureRefs: refs });
  for (const texture of Object.values(next ?? textures)) {
    if (texture.java?.key !== 'particle') continue;
    const painted = Object.values(objects).some((o) => cuboidFaces.some((f) => o.cuboid?.faces[f].texture === texture.id && o.cuboid.faces[f].variable === undefined));
    if (texture.id === particle && !painted) continue;
    const aliases = [...(texture.java.aliases ?? [])];
    change(texture, aliases.shift() ?? freeName('particle_texture', new Set([...taken, ...Object.keys(refs)])), aliases);
  }

  if (particle === java.particle && shadowed.length === 0) return { textures: next ?? textures, java };
  const { textureRefs: _refs, ...rest } = java;
  return { textures: next ?? textures, java: { ...rest, particle, ...(Object.keys(refs).length > 0 ? { textureRefs: refs } : {}) } };
}

/** `name`, or `name_2`, `name_3`, ... if it is taken. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  let free = name;
  for (let i = 2; taken.has(free); i++) free = `${name}_${i}`;
  return free;
}

/** Gives every texture of a Minecraft document a resource location: minecraft:block/<name>, variable "0", "1", ... */
export function withJavaRefs(textures: DocState['textures'], refs: Readonly<Record<string, string>> = {}): DocState['textures'] {
  const missing = Object.values(textures).filter((t) => !t.java);
  if (missing.length === 0) return textures;
  const taken = new Set([...textureNames(textures).keys(), ...Object.keys(refs)]);
  const next = { ...textures };
  let n = 0;
  for (const texture of missing) {
    while (taken.has(String(n))) n++;
    taken.add(String(n));
    next[texture.id] = { ...texture, java: { namespace: 'minecraft', folder: 'block', key: String(n) } };
  }
  return next;
}

/** Face textures that are not in `textures` become null (e.g. after the texture was removed). */
export function withKnownFaceTextures(obj: SceneObject, textures: Readonly<Record<string, unknown>>): SceneObject {
  const cuboid = obj.cuboid;
  if (!cuboid) return obj;
  const stale = cuboidFaces.filter((f) => cuboid.faces[f].texture !== null && !Object.hasOwn(textures, cuboid.faces[f].texture!));
  if (stale.length === 0) return obj;
  const faces = { ...cuboid.faces };
  for (const f of stale) faces[f] = withFaceTexture(faces[f], null, faces[f].variable);
  return { ...obj, cuboid: { ...cuboid, faces } };
}

/**
 * A face that names a variable without having a texture gets the variable's, as the game would with the exported
 * file. A face with a texture whose variable does not lead there keeps the texture and drops the variable.
 */
function bindFaceVariables(obj: SceneObject, names: ReadonlyMap<string, string>, refs: Readonly<Record<string, string>> = {}): SceneObject {
  const cuboid = obj.cuboid;
  if (!cuboid) return obj;
  let faces: Record<CuboidFaceName, CuboidFace> | null = null;
  for (const f of cuboidFaces) {
    const face = cuboid.faces[f];
    if (face.variable === undefined) continue;
    const id = variableTexture(names, refs, face.variable);
    if (face.texture === null ? id === undefined : id === face.texture) continue;
    (faces ??= { ...cuboid.faces })[f] = face.texture === null ? withFaceTexture(face, id!, face.variable) : withFaceTexture(face, face.texture);
  }
  return faces ? { ...obj, cuboid: { ...cuboid, faces } } : obj;
}
