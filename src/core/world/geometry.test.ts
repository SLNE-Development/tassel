import { describe, expect, it } from 'vitest';
import { buildingParts, courtyardOf } from './buildings';
import { MeshBuilder } from './meshBuilder';
import { ROAD_PROFILES, laneOffset, outerWidth } from './profiles';
import { roadParts } from './roadMesh';
import {
  checkRoads,
  cornerSetback,
  edgeElevation,
  flatEnv,
  lanePath,
  layoutRoads,
  nearestRoad,
  normalizeEdges,
  shortestPath,
  type WorldEnv,
} from './roads';
import { baseHeightAt, createTerrain, layerAt, paintTerrain, terrainMeshes } from './terrain';
import type { BuildingBlock, RoadNetwork, RoadNode } from './types';
import { arcThrough, insetPolygon, maxInset, offsetPolyline, pointInPolygon, signedArea } from './vec2';
import { carveHeight, carvedGround, prepareWater, waterAt, waterMeshes } from './water';

const node = (id: string, x: number, z: number, kind: RoadNode['kind'] = 'junction', radius?: number): RoadNode => ({ id, x, z, kind, ...(radius ? { radius } : {}) });
const net = (nodes: RoadNode[], edges: Parameters<typeof normalizeEdges>[0]): RoadNetwork => ({ nodes, edges: normalizeEdges(edges) });

/** Face normal (Newell) of a face of a mesh. */
function faceNormal(positions: readonly number[], face: readonly number[]): [number, number, number] {
  const n: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < face.length; i++) {
    const a = face[i] * 3;
    const b = face[(i + 1) % face.length] * 3;
    n[0] += (positions[a + 1] - positions[b + 1]) * (positions[a + 2] + positions[b + 2]);
    n[1] += (positions[a + 2] - positions[b + 2]) * (positions[a] + positions[b]);
    n[2] += (positions[a] - positions[b]) * (positions[a + 1] + positions[b + 1]);
  }
  return n;
}

describe('vec2', () => {
  it('offsets a polyline to the right of the direction of travel', () => {
    const line = offsetPolyline(
      [
        [0, 0],
        [10, 0],
      ],
      2,
    );
    // Travelling +x, the right-hand side is +z.
    expect(line).toEqual([
      [0, 2],
      [10, 2],
    ]);
    const corner = offsetPolyline(
      [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
      1,
    );
    // The mitred corner stays 1 m from both segments.
    expect(corner[1][0]).toBeCloseTo(9);
    expect(corner[1][1]).toBeCloseTo(1);
  });

  it('builds arcs with the requested sagitta', () => {
    const arc = arcThrough([0, 0], [100, 0], 10, 16);
    const mid = arc[8];
    expect(mid[0]).toBeCloseTo(50, 5);
    // Positive sagitta bulges to the right (+z for a chord along +x).
    expect(mid[1]).toBeCloseTo(10, 5);
    expect(arc[0]).toEqual([0, 0]);
    expect(arc[16]).toEqual([100, 0]);
  });

  it('insets polygons with clean mitred corners and detects collapse', () => {
    const square: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 40],
      [0, 40],
    ];
    const inner = insetPolygon(square, 12)!;
    expect(inner.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6))).toEqual([
      [12, 12],
      [28, 12],
      [28, 28],
      [12, 28],
    ]);
    expect(insetPolygon(square, 21)).toBeNull();
    expect(maxInset(square)).toBeCloseTo(20, 1);
    // Works the same for the opposite winding.
    expect(Math.abs(signedArea(insetPolygon([...square].reverse(), 12)!))).toBeCloseTo(256);
  });
});

describe('road layout', () => {
  it('computes junction setbacks so that the arms (with sidewalks) do not overlap', () => {
    expect(cornerSetback(5, 5, Math.PI / 2)).toBeCloseTo(5);
    // A T junction: the stem must start beyond the crossing road's sidewalk.
    const layout = layoutRoads(
      net(
        [node('w', -100, 0, 'open'), node('c', 0, 0), node('e', 100, 0, 'open'), node('s', 0, 100, 'open')],
        [
          { from: 'w', to: 'c', profile: 'haupt' },
          { from: 'c', to: 'e', profile: 'haupt' },
          { from: 'c', to: 's', profile: 'sammel' },
        ],
      ),
    );
    const c = layout.nodes[layout.nodeIndex.get('c')!];
    expect(c.type).toBe('junction');
    const stem = c.arms.find((a) => a.profile.id === 'sammel')!;
    expect(stem.setback).toBeGreaterThanOrEqual(outerWidth(ROAD_PROFILES.haupt) / 2);
    for (const arm of c.arms.filter((a) => a.profile.id === 'haupt')) expect(arm.setback).toBeGreaterThanOrEqual(outerWidth(ROAD_PROFILES.sammel) / 2);
  });

  it('makes one closed junction polygon around the node, facing up, plus sidewalk corners and zebra crossings', () => {
    const layout = layoutRoads(
      net(
        [node('a', -80, 0, 'open'), node('c', 0, 0), node('b', 60, 40, 'open'), node('d', 10, -90, 'open')],
        [
          { from: 'a', to: 'c', profile: 'sammel' },
          { from: 'c', to: 'b', profile: 'sammel' },
          { from: 'c', to: 'd', profile: 'anlieger' },
        ],
      ),
    );
    const parts = roadParts(layout, flatEnv);
    const junction = parts.find((p) => p.meta.part === 'junction')!;
    expect(junction.mesh.faces).toHaveLength(1);
    const face = junction.mesh.faces[0];
    expect(faceNormal(junction.mesh.positions, face)[1]).toBeGreaterThan(0);
    const pts = face.map((i): [number, number] => [junction.mesh.positions[i * 3], junction.mesh.positions[i * 3 + 2]]);
    expect(pointInPolygon([0, 0], pts)).toBe(true);
    expect(parts.some((p) => p.meta.part === 'corners' && p.kind === 'sidewalk')).toBe(true);
    const zebra = parts.find((p) => p.meta.part === 'zebra')!;
    expect(zebra.kind).toBe('marking');
    expect(zebra.meta.crossings).toBe(3);
    // Kerb ramps at the crossings.
    expect(parts.find((p) => p.kind === 'sidewalk' && p.meta.edge === 'a-c')!.meta.kerbRamps).toBe(2);
  });

  it('gives dead ends of car roads a turning circle and reports motorway dead ends', () => {
    const layout = layoutRoads(net([node('a', 0, 0), node('b', 100, 0), node('m', 0, 50), node('n', 300, 50)], [{ from: 'a', to: 'b', profile: 'anlieger' }, { from: 'm', to: 'n', profile: 'autobahn' }]));
    expect(layout.nodes[0].turningRadius).toBeGreaterThan(ROAD_PROFILES.anlieger.width / 2);
    expect(roadParts(layout, flatEnv).filter((p) => p.meta.part === 'turning_circle' && p.kind === 'road')).toHaveLength(2);
    const issues = checkRoads(layout);
    expect(issues.filter((i) => i.kind === 'dead_end_without_turning_circle').map((i) => i.nodeId).sort()).toEqual(['m', 'n']);
  });

  it('detects edges that cross without a junction', () => {
    const layout = layoutRoads(
      net([node('a', -50, 0, 'open'), node('b', 50, 0, 'open'), node('c', 0, -50, 'open'), node('d', 0, 50, 'open')], [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }]),
    );
    const kinds = checkRoads(layout).map((i) => i.kind);
    expect(kinds).toContain('crossing_without_junction');
    expect(kinds).toContain('disconnected');
  });

  it('finds connectivity, shortest routes and the nearest road', () => {
    const layout = layoutRoads(
      net(
        [node('a', 0, 0), node('b', 100, 0), node('c', 100, 100), node('x', 500, 500), node('y', 600, 500)],
        [
          { from: 'a', to: 'b' },
          { from: 'b', to: 'c' },
          { from: 'x', to: 'y' },
        ],
      ),
    );
    expect(shortestPath(layout, 'a', 'c')).toEqual({ nodes: ['a', 'b', 'c'], edges: [0, 1], length: 200 });
    expect(shortestPath(layout, 'a', 'y')).toBeNull();
    const near = nearestRoad(layout, [50, 3])!;
    expect(near.edgeId).toBe('a-b');
    expect(near.distance).toBeCloseTo(3);
    expect(near.side).toBe(1);
    expect(near.onCarriageway).toBe(true);
    expect(near.onRoad).toBe(true);
  });

  it('curves edges along a Bezier control point', () => {
    const layout = layoutRoads(net([node('a', 0, 0), node('b', 100, 0)], [{ from: 'a', to: 'b', curve: { control: [50, 50] } }]));
    const e = layout.edges[0];
    expect(e.line.length).toBeGreaterThan(8);
    // The curve's midpoint of a quadratic Bezier lies halfway towards the control point.
    expect(Math.max(...e.line.map((p) => p[1]))).toBeCloseTo(25, 0);
    expect(e.length).toBeGreaterThan(100);
  });

  it('raises edges over water to bridges with the clearance and ramps down to the ground', () => {
    const water = prepareWater([{ id: 'fluss', kind: 'river', path: [[0, -200], [0, 200]], width: 30, depth: 3, bank: 'boeschung' }], () => 0);
    const env: WorldEnv = { groundAt: () => 0, bedAt: (x, z) => carvedGround(water, [x, z], 0), water };
    const layout = layoutRoads(net([node('a', -300, 0, 'open'), node('b', 300, 0, 'open')], [{ from: 'a', to: 'b', profile: 'haupt' }]), env);
    const e = layout.edges[0];
    expect(e.bridges).toHaveLength(1);
    const bridge = e.bridges[0];
    expect(bridge.waterIds).toEqual(['fluss']);
    expect(bridge.waterLevel).toBeCloseTo(-0.5);
    // Underside of the deck (deck - 1 m) is 6 m above the water.
    expect(bridge.deck - 1 - bridge.waterLevel).toBeCloseTo(6);
    expect(edgeElevation(e, env, 300)).toBeCloseTo(bridge.deck);
    expect(edgeElevation(e, env, 5)).toBeCloseTo(0.05);
    // The ramp keeps the profile's grade.
    const s = bridge.s0 - 50;
    expect(edgeElevation(e, env, s)).toBeCloseTo(bridge.deck - 50 * ROAD_PROFILES.haupt.maxGrade, 5);
    expect(checkRoads(layout, env).filter((i) => i.kind === 'steep_ramp')).toEqual([]);
    const parts = roadParts(layout, env);
    const deck = parts.find((p) => p.kind === 'bridge')!;
    expect(deck.meta.over).toBe('fluss');
  });

  it('lifts the motorway over a crossing road and adds slip roads', () => {
    const layout = layoutRoads(
      net(
        [node('m1', 0, -600, 'open'), node('j', 0, 0), node('m2', 0, 600, 'open'), node('w', -400, 0, 'open'), node('e', 400, 0, 'open')],
        [
          { from: 'm1', to: 'j', profile: 'autobahn' },
          { from: 'j', to: 'm2', profile: 'autobahn' },
          { from: 'w', to: 'j', profile: 'bundes' },
          { from: 'j', to: 'e', profile: 'bundes' },
        ],
      ),
    );
    const j = layout.nodes[layout.nodeIndex.get('j')!];
    expect(j.type).toBe('motorway');
    expect(layout.ramps).toHaveLength(4);
    const motorway = layout.edges[0];
    expect(edgeElevation(motorway, flatEnv, motorway.length - 1)).toBeGreaterThan(6);
    expect(edgeElevation(motorway, flatEnv, 1)).toBeCloseTo(0.05);
    expect(edgeElevation(layout.edges[2], flatEnv, layout.edges[2].length - 1)).toBeCloseTo(0.05);
    expect(roadParts(layout, flatEnv).filter((p) => p.meta.part === 'ramp')).toHaveLength(4);
  });

  it('drives on the right lane and round roundabouts with the island on the left', () => {
    const straight = layoutRoads(net([node('a', 0, 0, 'open'), node('b', 100, 0, 'open')], [{ from: 'a', to: 'b', profile: 'sammel' }]));
    const forward = lanePath(straight, flatEnv, ['a', 'b']);
    expect(laneOffset(ROAD_PROFILES.sammel, 1)).toBeCloseTo(1.75);
    for (const p of forward.points) expect(p[2]).toBeCloseTo(1.75);
    const back = lanePath(straight, flatEnv, ['b', 'a']);
    for (const p of back.points) expect(p[2]).toBeCloseTo(-1.75);

    const round = layoutRoads(
      net(
        [node('w', -150, 0, 'open'), node('r', 0, 0, 'roundabout', 16), node('n', 0, -150, 'open')],
        [
          { from: 'w', to: 'r', profile: 'sammel' },
          { from: 'r', to: 'n', profile: 'sammel' },
        ],
      ),
    );
    const path = lanePath(round, flatEnv, ['w', 'r', 'n']);
    // Coming from the west and leaving north (-z), right-hand traffic goes round the south (+z) side.
    const near = path.points.filter((p) => Math.hypot(p[0], p[2]) < 16);
    expect(near.some((p) => p[2] > 8)).toBe(true);
    expect(near.some((p) => p[0] > 8)).toBe(true);
    expect(path.points[path.points.length - 1][2]).toBeCloseTo(-150 + (round.edges[1].length - round.edges[1].end));
  });
});

describe('terrain', () => {
  it('samples heights bilinearly and paints height, flatten and layers', () => {
    const t = createTerrain({ size: 100, resolution: 10 });
    expect(baseHeightAt(t, 12, -7)).toBe(0);
    const raised = paintTerrain(t, { mode: 'height', center: [0, 0], radius: 30, strength: 4 }).terrain;
    expect(baseHeightAt(raised, 0, 0)).toBeCloseTo(4);
    expect(baseHeightAt(raised, 40, 40)).toBe(0);
    // Between two grid vertices the height is interpolated linearly.
    const a = baseHeightAt(raised, 0, 0);
    const b = baseHeightAt(raised, 10, 0);
    expect(baseHeightAt(raised, 5, 0)).toBeCloseTo((a + b) / 2);
    const flat = paintTerrain(raised, { mode: 'flatten', center: [0, 0], radius: 50, strength: 1, target: 1 }).terrain;
    expect(baseHeightAt(flat, 0, 0)).toBeCloseTo(1);
    const sand = paintTerrain(t, { mode: 'layer', center: [0, 0], radius: 12, strength: 1, layer: 'sand' });
    expect(sand.changed).toBeGreaterThan(0);
    expect(layerAt(sand.terrain, 0, 0)).toBe('sand');
    expect(layerAt(sand.terrain, 45, 45)).toBe('gras');
    const meshes = terrainMeshes(sand.terrain, (_x, _z, h) => h);
    expect(meshes.map((m) => m.layer).sort()).toEqual(['gras', 'sand']);
    expect(meshes.reduce((n, m) => n + m.mesh.faces.length, 0)).toBe(200);
  });
});

describe('water', () => {
  const river = { id: 'r', kind: 'river' as const, path: [[0, -100], [30, 0], [0, 100]] as [number, number][], width: 20, depth: 3, bank: 'boeschung' as const };
  const lake = { id: 'l', kind: 'lake' as const, polygon: [[200, 0], [260, 0], [260, 60], [200, 60]] as [number, number][], depth: 4, bank: 'kai' as const };
  const water = prepareWater([river, lake], () => 0);

  it('knows which points lie in a river or lake', () => {
    expect(waterAt(water, [30, 0])?.body.id).toBe('r');
    expect(waterAt(water, [39, 0])?.body.id).toBe('r');
    expect(waterAt(water, [45, 0])).toBeNull();
    expect(waterAt(water, [230, 30])?.body.id).toBe('l');
    expect(waterAt(water, [190, 30])).toBeNull();
  });

  it('carves bed and embankments into the ground', () => {
    const r = water[0];
    expect(carveHeight(r, [30, 0])).toBeCloseTo(-3.5);
    // Outside the shore the embankment rises at 1:1.5 from the water level.
    expect(carveHeight(r, [43, 0])!).toBeCloseTo(-0.5 + 3 / 1.5, 1);
    expect(carvedGround(water, [100, 0], 0)).toBe(0);
    // Quays leave the ground outside untouched.
    expect(carveHeight(water[1], [190, 30])).toBeNull();
    expect(carveHeight(water[1], [230, 30])).toBeCloseTo(-4.5);
    const meshes = waterMeshes(r, () => 0);
    expect(meshes.surface.faces.length).toBeGreaterThan(10);
    expect(meshes.banks.faces.length).toBeGreaterThan(meshes.surface.faces.length);
  });
});

describe('building blocks', () => {
  const block: BuildingBlock = {
    id: 'b1',
    polygon: [
      [0, 0],
      [60, 0],
      [60, 45],
      [0, 45],
    ],
    floors: 4,
    floorHeight: 3,
    roof: 'gable',
    facadeStyle: 'altbau',
    courtyard: true,
    depth: 12,
  };

  it('builds a ring around a courtyard with roofs, windows and doors', () => {
    expect(courtyardOf(block)).not.toBeNull();
    const parts = buildingParts(block, () => 0);
    const kinds = new Set(parts.map((p) => p.meta.part));
    expect(kinds).toEqual(new Set(['walls', 'roof', 'windows', 'doors']));
    expect(parts.every((p) => p.kind === 'building')).toBe(true);
    const windows = parts.find((p) => p.meta.part === 'windows')!;
    expect(windows.meta.count).toBeGreaterThan(100);
    const roof = parts.find((p) => p.meta.part === 'roof')!;
    const ys = roof.mesh.positions.filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys)).toBeCloseTo(12 + 6 * Math.tan((40 * Math.PI) / 180), 3);
    // Every outer wall faces away from the block's centre.
    const walls = parts.filter((p) => p.meta.part === 'walls');
    for (const w of walls) {
      for (const f of w.mesh.faces) {
        const n = faceNormal(w.mesh.positions, f);
        const cx = f.reduce((s, i) => s + w.mesh.positions[i * 3], 0) / f.length;
        const cz = f.reduce((s, i) => s + w.mesh.positions[i * 3 + 2], 0) / f.length;
        const inCourtyard = cx > 12 + 1e-6 && cx < 48 - 1e-6 && cz > 12 + 1e-6 && cz < 33 - 1e-6;
        const outward = n[0] * (cx - 30) + n[2] * (cz - 22.5);
        if (!inCourtyard && (cx < 1e-6 || cx > 60 - 1e-6 || cz < 1e-6 || cz > 45 - 1e-6)) expect(outward).toBeGreaterThan(0);
      }
    }
  });

  it('falls back to a solid building when the block is too small for a courtyard', () => {
    const small = { ...block, polygon: [[0, 0], [20, 0], [20, 14], [0, 14]] as [number, number][], roof: 'hip' as const };
    expect(courtyardOf(small)).toBeNull();
    expect(buildingParts(small, () => 0).some((p) => p.meta.courtyard === true)).toBe(false);
  });
});

describe('mesh builder', () => {
  it('orients faces towards the requested side', () => {
    const b = new MeshBuilder();
    b.flat(
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
      0,
    );
    b.flat(
      [
        [0, 0],
        [1, 1],
        [1, 0],
      ],
      0,
    );
    const mesh = b.build();
    for (const f of mesh.faces) expect(faceNormal(mesh.positions, f)[1]).toBeGreaterThan(0);
  });
});
