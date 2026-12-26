// Content hashes of scene objects, for "replace only what changed" (scene.upsert_mesh, group.sync). DOM-free.
import { markNames } from '../mesh/topology';
import type { SceneObject } from '../types';

/**
 * Numbers are compared on a grid of 1e-6 (a micrometre for coordinates), so float noise from a generator
 * that recomputes the same geometry does not count as a change.
 */
const QUANTUM = 1e6;

/** Two independent 32-bit lanes (murmur-style mixing): 64 bits, so 6,400 objects never collide in practice. */
class Hasher {
  private a = 0x811c9dc5;
  private b = 0x9747b28c;

  int(value: number): this {
    // Integers above 2^31 (quantised big coordinates) still mix in their high part.
    const lo = value | 0;
    const hi = Math.floor(value / 4294967296) | 0;
    this.a = Math.imul(this.a ^ lo, 0x01000193);
    this.a = Math.imul(this.a ^ hi, 0x01000193);
    this.b = Math.imul(this.b ^ lo, 0x5bd1e995);
    this.b ^= this.b >>> 13;
    this.b = Math.imul(this.b ^ hi, 0x5bd1e995);
    this.b ^= this.b >>> 15;
    return this;
  }

  num(value: number): this {
    return this.int(Math.round(value * QUANTUM));
  }

  str(text: string): this {
    this.int(text.length);
    for (let i = 0; i < text.length; i++) this.int(text.charCodeAt(i));
    return this;
  }

  /** A marker between sections, so that [1,2][3] and [1][2,3] differ. */
  sep(tag: number): this {
    return this.int(0x7fff0000 + tag);
  }

  hex(): string {
    return (this.a >>> 0).toString(16).padStart(8, '0') + (this.b >>> 0).toString(16).padStart(8, '0');
  }
}

/** Everything about an object that a mesh generator decides. */
export interface ObjectContent {
  name: string;
  positions: readonly number[];
  faces: readonly (readonly number[])[];
  uvs?: readonly (readonly number[])[];
  seams?: readonly (readonly [number, number])[];
  sharp?: readonly (readonly [number, number])[];
  position: readonly number[];
  rotation: readonly number[];
  scale: readonly number[];
  groupId: string | null;
  materialId: string | null;
  smooth: boolean;
  /** Auto smooth angle and weighting; hashed only when set, so that objects without them keep their hash. */
  autoSmooth?: number;
  weightedNormals?: boolean;
  visible: boolean;
  meta?: Readonly<Record<string, string | number | boolean>>;
}

/**
 * The content hash of an object description: geometry (positions, faces, uvs, marked edges), transform, group, material,
 * smooth shading, visibility, name and metadata. Not included: the id, modifiers and animation keys.
 */
export function contentHash(c: ObjectContent): string {
  const h = new Hasher();
  h.str(c.name).sep(1);
  h.int(c.positions.length);
  for (let i = 0; i < c.positions.length; i++) h.num(c.positions[i]);
  h.sep(2).int(c.faces.length);
  for (const face of c.faces) {
    h.int(face.length);
    for (let i = 0; i < face.length; i++) h.int(face[i]);
  }
  h.sep(3);
  if (c.uvs) {
    h.int(c.uvs.length);
    for (const uv of c.uvs) {
      h.int(uv.length);
      for (let i = 0; i < uv.length; i++) h.num(uv[i]);
    }
  }
  // Only with marks, so that the hash of a mesh without them stays what it was.
  for (const name of markNames) {
    const edges = c[name];
    if (!edges) continue;
    h.sep(9).str(name).int(edges.length);
    for (const [a, b] of edges) h.int(a).int(b);
  }
  h.sep(4);
  for (const v of c.position) h.num(v);
  for (const v of c.rotation) h.num(v);
  for (const v of c.scale) h.num(v);
  h.sep(5).str(c.groupId ?? '').sep(6).str(c.materialId ?? '').sep(7).int(c.smooth ? 1 : 0).int(c.visible ? 1 : 0).sep(8);
  if (c.meta) {
    for (const key of Object.keys(c.meta).sort()) {
      const value = c.meta[key];
      h.str(key).str(typeof value).str(String(value));
    }
  }
  if (c.autoSmooth !== undefined) h.sep(10).num(c.autoSmooth);
  if (c.weightedNormals) h.sep(11).int(1);
  return h.hex();
}

const cache = new WeakMap<SceneObject, string>();

/** The content hash of an existing object (cached: objects are immutable). */
export function objectHash(obj: SceneObject): string {
  let hash = cache.get(obj);
  if (hash === undefined) {
    hash = contentHash({
      name: obj.name,
      positions: obj.mesh.positions,
      faces: obj.mesh.faces,
      uvs: obj.mesh.uvs,
      seams: obj.mesh.seams,
      sharp: obj.mesh.sharp,
      position: obj.transform.position,
      rotation: obj.transform.rotation,
      scale: obj.transform.scale,
      groupId: obj.groupId,
      materialId: obj.materialId,
      smooth: obj.smooth,
      autoSmooth: obj.autoSmooth,
      weightedNormals: obj.weightedNormals,
      visible: obj.visible,
      meta: obj.meta,
    });
    cache.set(obj, hash);
  }
  return hash;
}
