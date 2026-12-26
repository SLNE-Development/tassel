// A three.js object tree (as its loaders return it) → the plain data `import.file` adds to the document.
import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { BufferAttribute, BufferGeometry, InterleavedBufferAttribute, Material as ThreeMaterial, Mesh, Object3D } from 'three';
import type { ImportedScene, PolyMesh, Transform } from '../core/types';
import { restoreEdgeMarks } from './edgeMarks';
import { polygonLoops } from './polygons';
import { looksSmooth, soupToPolyMesh } from './soup';

type Attribute = BufferAttribute | InterleavedBufferAttribute;

/** The attribute as a plain array of floats (interleaved and normalised integer data is unpacked). */
function plain(attribute: Attribute | undefined, size: number): ArrayLike<number> | null {
  if (!attribute) return null;
  const direct = attribute as BufferAttribute;
  if (!('isInterleavedBufferAttribute' in attribute) && !attribute.normalized && attribute.itemSize === size) return direct.array;
  const out = new Float32Array(attribute.count * size);
  for (let i = 0; i < attribute.count; i++) {
    out[i * size] = attribute.getX(i);
    out[i * size + 1] = attribute.getY(i);
    if (size > 2) out[i * size + 2] = attribute.getZ(i);
  }
  return out;
}

const IDENTITY: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

/**
 * The matrix as position / rotation / scale, or null if it has no such form with a positive scale
 * (shear from non-uniformly scaled parents, mirroring, zero scale). Those are baked into the vertices instead.
 */
export function decomposeMatrix(matrix: Matrix4): Transform | null {
  if (!(matrix.determinant() > 0)) return null;
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  matrix.decompose(position, quaternion, scale);
  const back = new Matrix4().compose(position, quaternion, scale);
  const size = Math.max(...matrix.elements.map(Math.abs));
  if (!Number.isFinite(size)) return null;
  for (let i = 0; i < 16; i++) if (Math.abs(back.elements[i] - matrix.elements[i]) > 1e-6 * size) return null;
  const euler = new Euler().setFromQuaternion(quaternion, 'XYZ');
  const round = (x: number, digits: number) => Number(x.toFixed(digits)) || 0;
  return {
    position: [round(position.x, 9), round(position.y, 9), round(position.z, 9)],
    rotation: [round(MathUtils.radToDeg(euler.x), 6), round(MathUtils.radToDeg(euler.y), 6), round(MathUtils.radToDeg(euler.z), 6)],
    scale: [round(scale.x, 9), round(scale.y, 9), round(scale.z, 9)],
  };
}

export interface TreeOptions {
  /** True for sources whose v axis points down (glTF). */
  flipV: boolean;
  /** Index of a three material in the imported materials, or null for none. */
  material(material: ThreeMaterial): number | null;
  /** Name for nodes without one. */
  fallbackName: string;
  /** The node's name where the loader's `node.name` is not the original (GLTFLoader rewrites names); '' = it has none. */
  name?(node: Object3D): string;
  /** The polygon structure the file notes for a mesh (see polygons.ts), as read: untrusted. */
  polygons?(node: Mesh): unknown;
  /** The seams and sharp edges the file notes for a mesh (see edgeMarks.ts), as read: untrusted. */
  edgeMarks?(node: Mesh): unknown;
  /** The auto smooth angle and weighting the file notes for a mesh (`extras.tessel.shading`), as read: untrusted. */
  shading?(node: Mesh): unknown;
}

type ShadingNote = { autoSmooth?: number; weightedNormals?: true };

/**
 * The fields of a `shading` note that make sense (an angle is clamped to 0..180), or null if there are none. The note
 * is only written for smooth objects, so a mesh that has one is smooth whatever its normals look like.
 */
export function readShadingNote(note: unknown): ShadingNote | null {
  if (typeof note !== 'object' || note === null || Array.isArray(note)) return null;
  const { autoSmooth, weightedNormals } = note as Record<string, unknown>;
  const out: ShadingNote = {};
  if (typeof autoSmooth === 'number' && Number.isFinite(autoSmooth)) out.autoSmooth = Math.min(180, Math.max(0, autoSmooth));
  if (weightedNormals === true) out.weightedNormals = true;
  return out.autoSmooth !== undefined || out.weightedNormals ? out : null;
}

/**
 * Walks the tree. Every mesh becomes an object (one per material if it has several) carrying its world
 * transform; every node above meshes, except the root, becomes a group so the hierarchy survives.
 */
export function convertTree(root: Object3D, options: TreeOptions): Pick<ImportedScene, 'objects' | 'groups' | 'warnings'> & { dropped: number } {
  root.updateMatrixWorld(true);
  const objects: ImportedScene['objects'] = [];
  const groups: ImportedScene['groups'] = [];
  const warnings: string[] = [];
  let dropped = 0;
  const nameOf = (node: Object3D) => (options.name ? options.name(node) : node.name) || options.fallbackName;

  const isMesh = (node: Object3D): node is Mesh => (node as Mesh).isMesh === true && !!(node as Mesh).geometry?.attributes?.position;
  const meshCount = new Map<Object3D, number>();
  const count = (node: Object3D): number => {
    let n = isMesh(node) ? 1 : 0;
    for (const child of node.children) n += count(child);
    meshCount.set(node, n);
    return n;
  };
  count(root);

  // Meshes that share a geometry and need no baking share the converted mesh.
  const shared = new Map<BufferGeometry, { mesh: PolyMesh; smooth: boolean }>();
  function addMesh(node: Mesh, group: number | null) {
    const geometry = node.geometry;
    const transform = decomposeMatrix(node.matrixWorld);
    const positions = plain(geometry.attributes.position, 3)!;
    const indices = geometry.index ? geometry.index.array : null;
    const uvs = plain(geometry.attributes.uv, 2);
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    // Several materials: one object per material, from the geometry's groups.
    const byMaterial = new Map<number, { start: number; count: number }[]>();
    if (Array.isArray(node.material) && geometry.groups.length > 0) {
      for (const g of geometry.groups) {
        const list = byMaterial.get(g.materialIndex ?? 0) ?? [];
        list.push({ start: g.start, count: g.count });
        byMaterial.set(g.materialIndex ?? 0, list);
      }
    }
    const name = nameOf(node);
    const note = readShadingNote(options.shading?.(node));
    const smooth = () => looksSmooth(plain(geometry.attributes.normal, 3), indices, positions.length / 3);
    const push = (mesh: PolyMesh, isSmooth: boolean, material: ThreeMaterial | undefined) => {
      if (mesh.faces.length === 0) return;
      objects.push({ name, mesh, transform: transform ?? IDENTITY, smooth: isSmooth || note !== null, ...(note ?? {}), material: material ? options.material(material) : null, group });
    };

    if (byMaterial.size <= 1) {
      let converted = transform ? shared.get(geometry) : undefined;
      if (!converted) {
        const input = { positions, indices, uvs, flipV: options.flipV, matrix: transform ? null : node.matrixWorld.elements };
        let result: ReturnType<typeof soupToPolyMesh> | null = null;
        const noted = options.polygons?.(node);
        if (noted !== undefined && noted !== null) {
          // Polygons only if the note fits the triangles and every polygon survives; otherwise the triangles as they are.
          const polygons = polygonLoops(noted, indices, positions.length / 3);
          const restored = typeof polygons === 'string' ? null : soupToPolyMesh({ ...input, polygons });
          if (restored && restored.dropped === 0) result = restored;
          else {
            const problem = typeof polygons === 'string' ? polygons : `${restored!.dropped} polygon(s) are degenerate`;
            warnings.push(`"${name}": the polygon structure stored in the file does not fit its triangles (${problem}), so the mesh was imported as triangles`);
          }
        }
        result ??= soupToPolyMesh(input);
        dropped += result.dropped;
        let mesh = result.mesh;
        const marked = options.edgeMarks?.(node);
        if (marked !== undefined && marked !== null) {
          const restored = restoreEdgeMarks(mesh, marked, result.sourceVertices);
          mesh = restored.mesh;
          if (restored.dropped > 0) warnings.push(`"${name}": ${restored.dropped} marked edge(s) stored in the file do not fit its mesh and were left out`);
        }
        converted = { mesh, smooth: smooth() };
        if (transform) shared.set(geometry, converted);
      }
      push(converted.mesh, converted.smooth, materials[byMaterial.size === 1 ? [...byMaterial.keys()][0] : 0]);
      return;
    }
    const isSmooth = smooth();
    for (const [materialIndex, ranges] of byMaterial) {
      // The ranges of one material, joined into one index list.
      const joined: number[] = [];
      for (const { start, count: length } of ranges) {
        for (let i = start; i < start + length; i++) joined.push(indices ? indices[i] : i);
      }
      const result = soupToPolyMesh({ positions, indices: joined, uvs, flipV: options.flipV, matrix: transform ? null : node.matrixWorld.elements });
      dropped += result.dropped;
      push(result.mesh, isSmooth, materials[materialIndex]);
    }
  }

  function visit(node: Object3D, parentGroup: number | null) {
    let group = parentGroup;
    const below = (meshCount.get(node) ?? 0) - (isMesh(node) ? 1 : 0);
    if (node !== root && below > 0) group = groups.push({ name: nameOf(node), parent: parentGroup }) - 1;
    if (isMesh(node)) addMesh(node, group);
    for (const child of node.children) if ((meshCount.get(child) ?? 0) > 0) visit(child, group);
  }
  visit(root, null);
  return { objects, groups, warnings, dropped };
}
