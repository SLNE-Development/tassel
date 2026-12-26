import type { Edge, PolyMesh } from '../../types';
import { indices, type Blend, type MeshSources, type VertexSource } from '../attributes';
import { edgeFaces, edgeKey } from '../topology';
import type { MeshOpResult } from './types';
import { edgeChains, position, sub, vertexCount } from './util';

/**
 * Connects two edge loops (or two open edge chains) with `segments` rows of quads. The edges must form exactly two
 * chains with the same number of edges, both closed or both open; their edges may have at most one face each.
 * The quads run opposite to the faces already at the loops, so a shell stays consistently wound; wire loops
 * without faces follow the walk of the first. The pairing (rotation of a loop, direction of the second) is the one
 * with the smallest sum of squared distances, ties go to the lowest index. Vertices of inner rows lie on the line
 * between the two loop vertices (`on: false`). Selects the new faces; their UVs come from the neighbours.
 */
export function bridgeLoops(mesh: PolyMesh, edges: readonly Edge[], { segments = 1 } = {}): MeshOpResult {
  if (!Number.isInteger(segments) || segments < 1 || segments > 64) throw new Error('segments must be a whole number from 1 to 64');
  const uses = edgeFaces(mesh);
  for (const [a, b] of edges) {
    const count = uses.get(edgeKey(a, b))?.length ?? 0;
    if (count === 0) throw new Error(`The mesh has no edge between vertices ${a} and ${b}`);
    if (count > 1) throw new Error(`Edge ${a}-${b} has ${count} faces: bridge works on open edges (at most one face) such as the rim of a hole`);
  }
  const chains = edgeChains(edges);
  if (chains.length !== 2) {
    throw new Error(`Bridge needs the selected edges to form exactly two loops or chains (${chains.length} found)`);
  }
  const [first, second] = chains;
  if (first.closed !== second.closed) throw new Error('Bridge needs two closed loops or two open chains, not one of each');
  const edgeCount = (chain: { vertices: number[]; closed: boolean }) => (chain.closed ? chain.vertices.length : chain.vertices.length - 1);
  if (edgeCount(first) !== edgeCount(second)) {
    throw new Error(`The two chains need the same number of edges to be bridged (${edgeCount(first)} and ${edgeCount(second)})`);
  }
  const closed = first.closed;
  const n = edgeCount(first);

  // Which way the faces already there run along a chain: + when along the walk, - when against it.
  const directed = new Set<string>();
  for (const face of mesh.faces) face.forEach((a, i) => directed.add(`${a}>${face[(i + 1) % face.length]}`));
  const evidence = (vertices: readonly number[]): number => {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = vertices[i];
      const b = vertices[(i + 1) % vertices.length];
      if (directed.has(`${a}>${b}`)) sum++;
      if (directed.has(`${b}>${a}`)) sum--;
    }
    return sum;
  };
  const turned = (vertices: readonly number[]) => [...vertices].reverse();
  const evidenceA = evidence(first.vertices);
  const evidenceB = evidence(second.vertices);
  // The quad runs along A and against B, so A's faces must run against its walk and B's along it.
  const optionsA = evidenceA === 0 ? [first.vertices, turned(first.vertices)] : [evidenceA < 0 ? first.vertices : turned(first.vertices)];
  const optionsB = evidenceB === 0 ? [second.vertices, turned(second.vertices)] : [evidenceB > 0 ? second.vertices : turned(second.vertices)];
  // Two chains without faces: only the relative direction matters, the quads follow the first chain's walk.
  if (evidenceA === 0 && evidenceB === 0) optionsA.length = 1;

  let best: { a: readonly number[]; b: number[]; cost: number } | null = null;
  for (const a of optionsA) {
    for (const b of optionsB) {
      const columns = a.length;
      for (let k = 0; k < (closed ? columns : 1); k++) {
        const paired = a.map((_, i) => b[(k + i) % columns]);
        let cost = 0;
        a.forEach((v, i) => {
          const d = sub(position(mesh, v), position(mesh, paired[i]));
          cost += d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        });
        if (!best || cost < best.cost - 1e-12) best = { a, b: paired, cost };
      }
    }
  }
  const { a: rowA, b: rowB } = best!;

  const count = vertexCount(mesh);
  const positions = [...mesh.positions];
  const extra: VertexSource[] = [];
  const rows: number[][] = [rowA as number[]];
  for (let r = 1; r < segments; r++) {
    const t = r / segments;
    rows.push(
      rowA.map((va, i) => {
        const vb = rowB[i];
        for (let k = 0; k < 3; k++) positions.push(mesh.positions[va * 3 + k] * (1 - t) + mesh.positions[vb * 3 + k] * t);
        const from: Blend = [[va, 1 - t], [vb, t]];
        extra.push({ from, on: false });
        return positions.length / 3 - 1;
      }),
    );
  }
  rows.push(rowB);

  const quads: number[][] = [];
  for (let r = 0; r < segments; r++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % rowA.length;
      quads.push([rows[r][i], rows[r][j], rows[r + 1][j], rows[r + 1][i]]);
    }
  }
  const faces = [...mesh.faces, ...quads];
  const sources = (): MeshSources => ({
    vertices: [...indices(count).map((v): VertexSource => ({ from: [[v, 1]], on: true })), ...extra],
    faces: [...indices(mesh.faces.length), ...quads.map(() => -1)],
  });
  return { mesh: { positions, faces }, sources, faces: quads.map((_, i) => mesh.faces.length + i) };
}
