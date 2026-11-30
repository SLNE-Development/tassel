// Road network layout: the graph of nodes and edges turned into centre lines, junction setbacks,
// elevations (bridges over water, motorway overpasses) and motorway ramps. Also the graph queries
// (nearest road, connectivity, checks) and the lane paths vehicles follow. DOM-free.
import { laneOffset, outerWidth, ROAD_PROFILES, type RoadProfile } from './profiles';
import type { RoadEdge, RoadEdgeInput, RoadNetwork, RoadNode } from './types';
import { waterAt, type PreparedWater } from './water';
import {
  add,
  angle,
  arcThrough,
  closestOnPolyline,
  cubicBezier,
  cumulative,
  dist,
  lineIntersect,
  norm,
  offsetPolyline,
  pointAt,
  quadBezier,
  right,
  scale,
  segmentIntersect,
  sub,
  type P2,
} from './vec2';

/** What the roads need to know about the ground and the water. */
export interface WorldEnv {
  /** Painted ground height (without river beds). */
  groundAt(x: number, z: number): number;
  /** Ground height with river beds and banks carved in (for bridge piers). */
  bedAt(x: number, z: number): number;
  water: readonly PreparedWater[];
}

export const flatEnv: WorldEnv = { groundAt: () => 0, bedAt: () => 0, water: [] };

/** Default clearance under bridges in meters. */
export const DEFAULT_CLEARANCE = 6;
/** Thickness of a bridge deck. */
export const DECK = 1;
/** Road surfaces lie this much above the ground so that they do not flicker with the terrain. */
export const ROAD_LIFT = 0.05;
/** Width of the ring road of a roundabout. */
export const RING_WIDTH = 6.5;
/** Flare between a roundabout's ring and the arm's normal cross section. */
const ROUNDABOUT_FLARE = 4;
/** Width of a motorway slip road. */
export const RAMP_WIDTH = 4.5;

export interface Arm {
  /** Index into `RoadLayout.edges`. */
  edge: number;
  /** The node is the edge's `from` node. */
  atStart: boolean;
  /** Unit direction from the node along the edge. */
  dir: [number, number];
  angle: number;
  profile: RoadProfile;
  /** Distance from the node where the edge's own cross section starts. */
  setback: number;
}

export type NodeType = 'isolated' | 'end' | 'open' | 'junction' | 'roundabout' | 'motorway';

export interface NodeInfo {
  node: RoadNode;
  pos: [number, number];
  /** Sorted by angle (counter-clockwise in atan2(z, x)). */
  arms: Arm[];
  type: NodeType;
  /** Dead end with a turning circle: its radius (outer edge of the carriageway). */
  turningRadius?: number;
  /** Roundabout: outer radius of the ring. */
  ringRadius?: number;
  /** Road surface height at the node. */
  y: number;
}

export interface Bridge {
  /** Distances along the edge's centre line where the deck is over water (before the ramps). */
  s0: number;
  s1: number;
  waterIds: string[];
  /** Height of the road surface on the bridge. */
  deck: number;
  /** Water surface below. */
  waterLevel: number;
}

export interface EdgeInfo {
  edge: RoadEdge;
  profile: RoadProfile;
  from: number;
  to: number;
  /** Centre line from the `from` node to the `to` node. */
  line: [number, number][];
  cum: number[];
  length: number;
  /** The edge's own cross section runs from `start` to `end` (distances along `line`). */
  start: number;
  end: number;
  bridges: Bridge[];
  /** Extra height at the ends for motorway overpasses: [height at from, height at to] above ground. */
  overpass: [number, number];
  /** Grades actually needed by bridge ramps where the edge was too short for the profile's maximum. */
  steepRamps: number[];
}

export interface Ramp {
  /** Motorway junction node. */
  node: number;
  motorwayEdge: number;
  roadEdge: number;
  line: [number, number][];
}

export interface RoadLayout {
  nodes: NodeInfo[];
  edges: EdgeInfo[];
  ramps: Ramp[];
  nodeIndex: Map<string, number>;
  clearance: number;
}

/** Edge ids default to "<from>-<to>" (made unique with a suffix). */
export function normalizeEdges(edges: readonly RoadEdgeInput[]): RoadEdge[] {
  const taken = new Set<string>();
  return edges.map((e) => {
    let id = e.id ?? `${e.from}-${e.to}`;
    if (taken.has(id)) {
      let i = 2;
      while (taken.has(`${id}.${i}`)) i++;
      id = `${id}.${i}`;
    }
    taken.add(id);
    return { id, from: e.from, to: e.to, profile: e.profile ?? 'sammel', ...(e.curve ? { curve: e.curve } : {}) };
  });
}

/** Problems that make a network unusable: unknown node references, duplicate node ids, loops. */
export function networkErrors(network: RoadNetwork): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const n of network.nodes) {
    if (ids.has(n.id)) errors.push(`Node id "${n.id}" is used twice`);
    ids.add(n.id);
  }
  for (const e of network.edges) {
    if (!ids.has(e.from)) errors.push(`Edge "${e.id}" starts at unknown node "${e.from}"`);
    if (!ids.has(e.to)) errors.push(`Edge "${e.id}" ends at unknown node "${e.to}"`);
    if (e.from === e.to) errors.push(`Edge "${e.id}" starts and ends at the same node`);
  }
  return errors;
}

/** The centre line of an edge from node a to node b. */
export function edgeCenterLine(edge: Pick<RoadEdge, 'curve'>, a: P2, b: P2): [number, number][] {
  const chord = dist(a, b);
  if (edge.curve?.control) {
    const n = Math.max(8, Math.min(64, Math.ceil(chord / 4)));
    return quadBezier(a, edge.curve.control, b, n);
  }
  if (edge.curve?.arc) {
    const n = Math.max(8, Math.min(64, Math.ceil(chord / 4)));
    return arcThrough(a, b, edge.curve.arc, n);
  }
  return [
    [a[0], a[1]],
    [b[0], b[1]],
  ];
}

/** Distance along arm i at which its side towards arm j meets arm j's side, for half widths wi, wj and the angle theta from i to j. */
export function cornerSetback(wi: number, wj: number, theta: number): number {
  if (theta >= Math.PI - 1e-3) return 0;
  const s = Math.sin(theta);
  return Math.max(0, (wj + wi * Math.cos(theta)) / s);
}

const halfOuter = (p: RoadProfile) => outerWidth(p) / 2;
const cornerRadius = (p: RoadProfile) => (p.sidewalk > 0 ? 3 : p.id === 'autobahn' ? 6 : 1);
export const turningRadiusOf = (p: RoadProfile) => 6 + 0.6 * p.width;

/** Setbacks of the arms of a plain junction: far enough out that neighbouring arms (with sidewalks) do not overlap. */
function junctionSetbacks(arms: readonly Arm[]): number[] {
  const n = arms.length;
  if (n < 2) return arms.map(() => 0);
  const out = arms.map((a) => (n > 2 ? a.profile.width / 2 : 0));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    let theta = arms[j].angle - arms[i].angle;
    while (theta <= 0) theta += 2 * Math.PI;
    if (n === 2 && theta > Math.PI) continue;
    const wi = halfOuter(arms[i].profile);
    const wj = halfOuter(arms[j].profile);
    const r = Math.max(cornerRadius(arms[i].profile), cornerRadius(arms[j].profile));
    if (theta < Math.PI - 1e-3) {
      out[i] = Math.max(out[i], cornerSetback(wi, wj, theta) + r);
      out[j] = Math.max(out[j], cornerSetback(wj, wi, theta) + r);
    }
  }
  return out;
}

export function layoutRoads(network: RoadNetwork, env: WorldEnv = flatEnv): RoadLayout {
  const clearance = network.clearance ?? DEFAULT_CLEARANCE;
  const nodeIndex = new Map<string, number>();
  const nodes: NodeInfo[] = network.nodes.map((node, i) => {
    nodeIndex.set(node.id, i);
    return { node, pos: [node.x, node.z], arms: [], type: 'isolated', y: env.groundAt(node.x, node.z) + ROAD_LIFT };
  });
  const edges: EdgeInfo[] = [];
  for (const edge of network.edges) {
    const from = nodeIndex.get(edge.from);
    const to = nodeIndex.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const line = edgeCenterLine(edge, nodes[from].pos, nodes[to].pos);
    const cum = cumulative(line);
    const length = cum[cum.length - 1];
    if (length < 0.5) continue;
    const profile = ROAD_PROFILES[edge.profile];
    const index = edges.length;
    edges.push({ edge, profile, from, to, line, cum, length, start: 0, end: length, bridges: [], overpass: [0, 0], steepRamps: [] });
    const n = line.length;
    const d0 = norm(sub(line[1], line[0]));
    const d1 = norm(sub(line[n - 2], line[n - 1]));
    nodes[from].arms.push({ edge: index, atStart: true, dir: d0, angle: angle(d0), profile, setback: 0 });
    nodes[to].arms.push({ edge: index, atStart: false, dir: d1, angle: angle(d1), profile, setback: 0 });
  }

  for (const info of nodes) {
    info.arms.sort((a, b) => a.angle - b.angle);
    const arms = info.arms;
    const motorway = arms.filter((a) => a.profile.id === 'autobahn');
    const minor = arms.filter((a) => a.profile.id !== 'autobahn');
    if (arms.length === 0) info.type = 'isolated';
    else if (info.node.kind === 'roundabout') info.type = 'roundabout';
    else if (info.node.kind === 'open' && arms.length === 1) info.type = 'open';
    else if (arms.length === 1) info.type = 'end';
    else if (motorway.length === 2 && minor.length >= 1) info.type = 'motorway';
    else info.type = 'junction';

    if (info.type === 'end') {
      const p = arms[0].profile;
      if (p.turningCircle) {
        const r = turningRadiusOf(p);
        info.turningRadius = r;
        arms[0].setback = Math.sqrt(r * r - (p.width / 2) ** 2);
      }
    } else if (info.type === 'roundabout') {
      const r = info.node.radius ?? Math.max(14, ...arms.map((a) => halfOuter(a.profile) + 8));
      info.ringRadius = r;
      for (const a of arms) a.setback = r + ROUNDABOUT_FLARE;
    } else if (info.type === 'junction') {
      junctionSetbacks(arms).forEach((s, i) => (arms[i].setback = s));
    } else if (info.type === 'motorway') {
      junctionSetbacks(motorway).forEach((s, i) => (motorway[i].setback = s));
      if (minor.length >= 2) junctionSetbacks(minor).forEach((s, i) => (minor[i].setback = s));
      const lift = clearance + DECK;
      for (const a of motorway) edges[a.edge].overpass[a.atStart ? 0 : 1] = lift;
    }
  }

  // Setbacks may take at most 45 % of an edge each, so that something of the edge remains.
  for (const info of nodes) {
    for (const a of info.arms) {
      const e = edges[a.edge];
      const s = Math.min(a.setback, e.length * 0.45);
      a.setback = s;
      if (a.atStart) e.start = s;
      else e.end = e.length - s;
    }
  }

  for (const e of edges) e.bridges = findBridges(e, env, clearance);
  for (const info of nodes) {
    if (info.type === 'motorway') info.y = env.groundAt(info.pos[0], info.pos[1]) + clearance + DECK + ROAD_LIFT;
  }

  const ramps: Ramp[] = [];
  nodes.forEach((info, n) => {
    if (info.type !== 'motorway') return;
    const arms = info.arms;
    for (let i = 0; i < arms.length; i++) {
      const a = arms[i];
      const b = arms[(i + 1) % arms.length];
      const aMotor = a.profile.id === 'autobahn';
      const bMotor = b.profile.id === 'autobahn';
      if (aMotor === bMotor) continue;
      ramps.push(motorwayRamp(n, info, aMotor ? a : b, aMotor ? b : a, edges, aMotor, clearance));
    }
  });

  return { nodes, edges, ramps, nodeIndex, clearance };
}

/**
 * A slip road in the sector between a motorway arm and a road arm. `motorFirst`: the road arm follows the
 * motorway arm counter-clockwise, so the ramp lies on the motorway arm's right side.
 */
function motorwayRamp(nodeIndex: number, info: NodeInfo, motor: Arm, road: Arm, edges: EdgeInfo[], motorFirst: boolean, clearance: number): Ramp {
  const me = edges[motor.edge];
  const re = edges[road.edge];
  const climb = (clearance + DECK) / motor.profile.maxGrade;
  const la = Math.min(me.length * 0.8, climb + 30);
  const lr = Math.min(re.length * 0.8, Math.max(35, motor.profile.width / 2 + 30));
  const along = (e: EdgeInfo, atStart: boolean, s: number) => pointAt(e.line, e.cum, atStart ? s : e.length - s).point;
  const pa = along(me, motor.atStart, la);
  const pr = along(re, road.atStart, lr);
  // Side of each arm that faces the other one.
  const sideA = motorFirst ? right(motor.dir) : scale(right(motor.dir), -1);
  const sideR = motorFirst ? scale(right(road.dir), -1) : right(road.dir);
  const p0 = add(pa, scale(sideA, motor.profile.width / 2 + RAMP_WIDTH / 2 + 1));
  const p3 = add(pr, scale(sideR, road.profile.width / 2 + road.profile.sidewalk + RAMP_WIDTH / 2 + 0.5));
  const c1 = sub(p0, scale(motor.dir, la * 0.45));
  const c2 = add(p3, scale(sideR, Math.min(lr, dist(p0, p3)) * 0.5));
  return { node: nodeIndex, motorwayEdge: motor.edge, roadEdge: road.edge, line: cubicBezier(p0, c1, c2, p3, 24) };
}

/** Stretches of an edge over water, with deck heights. */
function findBridges(e: EdgeInfo, env: WorldEnv, clearance: number): Bridge[] {
  if (env.water.length === 0) return [];
  const step = 2;
  const spans: { s0: number; s1: number; water: Set<string>; level: number }[] = [];
  let open: (typeof spans)[number] | null = null;
  for (let s = 0; s <= e.length + 1e-9; s += step) {
    const p = pointAt(e.line, e.cum, s).point;
    const w = waterAt(env.water, p);
    if (w) {
      if (open && s - open.s1 <= step * 3) {
        open.s1 = s;
        open.water.add(w.body.id);
        open.level = Math.max(open.level, w.level);
      } else {
        open = { s0: s, s1: s, water: new Set([w.body.id]), level: w.level };
        spans.push(open);
      }
    }
  }
  return spans.map((sp) => {
    // The deck reaches a few meters onto the banks on both sides.
    const s0 = Math.max(0, sp.s0 - 4);
    const s1 = Math.min(e.length, sp.s1 + 4);
    return { s0, s1, waterIds: [...sp.water], deck: sp.level + clearance + DECK, waterLevel: sp.level };
  });
}

/**
 * Road surface height at distance s along an edge: the ground, raised to the bridge decks and overpasses
 * with ramps at the profile's maximum grade (steeper where the edge is too short; see `steepRamps`).
 */
export function edgeElevation(e: EdgeInfo, env: WorldEnv, s: number): number {
  const p = pointAt(e.line, e.cum, s).point;
  let y = env.groundAt(p[0], p[1]) + ROAD_LIFT;
  const grade = e.profile.maxGrade;
  if (e.bridges.length > 0) {
    const p0 = pointAt(e.line, e.cum, e.start).point;
    const p1 = pointAt(e.line, e.cum, e.end).point;
    const y0 = env.groundAt(p0[0], p0[1]) + ROAD_LIFT;
    const y1 = env.groundAt(p1[0], p1[1]) + ROAD_LIFT;
    for (const b of e.bridges) {
      const before = Math.max(0, b.s0 - s);
      const after = Math.max(0, s - b.s1);
      // Ramps must be down by the trimmed ends of the edge (where the junctions are).
      const g0 = b.s0 > e.start + 1 ? Math.max(grade, (b.deck - y0) / (b.s0 - e.start)) : grade;
      const g1 = e.end - 1 > b.s1 ? Math.max(grade, (b.deck - y1) / (e.end - b.s1)) : grade;
      y = Math.max(y, b.deck - (before > 0 ? before * g0 : after * g1));
    }
  }
  const ends: [number, number] = [s, e.length - s];
  for (const k of [0, 1] as const) {
    const lift = e.overpass[k];
    if (lift <= 0) continue;
    const runway = Math.max(1, Math.min(lift / grade, e.length * 0.9));
    const ground = env.groundAt(p[0], p[1]);
    y = Math.max(y, ground + ROAD_LIFT + lift * Math.max(0, 1 - ends[k] / runway));
  }
  return y;
}

/** Grades steeper than the profile allows, per bridge or overpass of the edge (for road_check). */
export function steepRampGrades(e: EdgeInfo, env: WorldEnv): number[] {
  const out: number[] = [];
  for (const b of e.bridges) {
    const p0 = pointAt(e.line, e.cum, e.start).point;
    const p1 = pointAt(e.line, e.cum, e.end).point;
    const g0 = b.s0 - e.start > 0.5 ? (b.deck - env.groundAt(p0[0], p0[1])) / (b.s0 - e.start) : Infinity;
    const g1 = e.end - b.s1 > 0.5 ? (b.deck - env.groundAt(p1[0], p1[1])) / (e.end - b.s1) : Infinity;
    for (const g of [g0, g1]) if (g > e.profile.maxGrade + 1e-6) out.push(g);
  }
  for (const k of [0, 1] as const) {
    const lift = e.overpass[k];
    if (lift > 0 && lift / e.profile.maxGrade > e.length * 0.9) out.push(lift / (e.length * 0.9));
  }
  return out;
}

/**
 * The highest the terrain may be at a point so that it never pokes through a road surface: the road
 * surface minus a little within `margin` meters around roads, junctions and ramps (bridges and other
 * stretches clearly above the ground excluded). null where no road is near.
 */
export function roadGroundLimit(layout: RoadLayout, env: WorldEnv, margin: number): (x: number, z: number) => number | null {
  const DROP = 0.12;
  const edges = layout.edges.map((e) => {
    const reach = outerWidth(e.profile) / 2 + margin;
    const xs = e.line.map((p) => p[0]);
    const zs = e.line.map((p) => p[1]);
    return { e, reach, box: [Math.min(...xs) - reach, Math.min(...zs) - reach, Math.max(...xs) + reach, Math.max(...zs) + reach] };
  });
  const discs = layout.nodes
    .filter((n) => n.type === 'junction' || n.type === 'roundabout' || (n.type === 'end' && n.turningRadius !== undefined))
    .map((n) => {
      const sw = Math.max(0, ...n.arms.map((a) => a.profile.sidewalk));
      const r = n.ringRadius ?? n.turningRadius ?? Math.max(0, ...n.arms.map((a) => a.setback));
      return { n, r: r + sw + margin };
    });
  const ramps = layout.ramps.map((r) => r.line);
  return (x, z) => {
    let limit = Infinity;
    for (const { e, reach, box } of edges) {
      if (x < box[0] || z < box[1] || x > box[2] || z > box[3]) continue;
      const hit = closestOnPolyline([x, z], e.line);
      if (hit.distance > reach) continue;
      const y = edgeElevation(e, env, hit.along);
      if (y - env.groundAt(hit.point[0], hit.point[1]) > 1.5) continue;
      limit = Math.min(limit, y - DROP);
    }
    for (const { n, r } of discs) if (Math.hypot(x - n.pos[0], z - n.pos[1]) <= r) limit = Math.min(limit, n.y - DROP);
    for (const line of ramps) {
      const hit = closestOnPolyline([x, z], line);
      if (hit.distance <= RAMP_WIDTH / 2 + margin) limit = Math.min(limit, env.groundAt(hit.point[0], hit.point[1]) + ROAD_LIFT - DROP);
    }
    return Number.isFinite(limit) ? limit : null;
  };
}

// ------------------------------------------------------------------ queries

/** The closest point on any road to [x, z]. */
export function nearestRoad(layout: RoadLayout, p: P2) {
  let best: { edge: EdgeInfo; hit: ReturnType<typeof closestOnPolyline> } | null = null;
  for (const e of layout.edges) {
    const hit = closestOnPolyline(p, e.line);
    if (!best || hit.distance < best.hit.distance) best = { edge: e, hit };
  }
  if (!best) return null;
  const { edge, hit } = best;
  const segDir = norm(sub(edge.line[hit.segment + 1], edge.line[hit.segment]));
  const side = Math.sign((p[0] - hit.point[0]) * right(segDir)[0] + (p[1] - hit.point[1]) * right(segDir)[1]);
  return {
    edgeId: edge.edge.id,
    profile: edge.profile.id,
    point: hit.point,
    distance: hit.distance,
    along: hit.along,
    length: edge.length,
    /** +1 right of from->to, -1 left, 0 on the centre line. */
    side,
    onCarriageway: hit.distance <= edge.profile.width / 2,
    onRoad: hit.distance <= outerWidth(edge.profile) / 2,
    from: edge.edge.from,
    to: edge.edge.to,
  };
}

/** Shortest path (by centre line length) between two nodes, as node ids and edge indices; null if unreachable. */
export function shortestPath(layout: RoadLayout, a: string, b: string): { nodes: string[]; edges: number[]; length: number } | null {
  const ia = layout.nodeIndex.get(a);
  const ib = layout.nodeIndex.get(b);
  if (ia === undefined || ib === undefined) return null;
  const distTo = new Map<number, number>([[ia, 0]]);
  const prev = new Map<number, { node: number; edge: number }>();
  const done = new Set<number>();
  const adjacent = (n: number) => layout.nodes[n].arms.map((arm) => ({ edge: arm.edge, other: arm.atStart ? layout.edges[arm.edge].to : layout.edges[arm.edge].from }));
  for (;;) {
    let current = -1;
    let best = Infinity;
    for (const [n, d] of distTo) if (!done.has(n) && d < best) [current, best] = [n, d];
    if (current < 0) return null;
    if (current === ib) break;
    done.add(current);
    for (const { edge, other } of adjacent(current)) {
      const d = best + layout.edges[edge].length;
      if (d < (distTo.get(other) ?? Infinity)) {
        distTo.set(other, d);
        prev.set(other, { node: current, edge });
      }
    }
  }
  const nodes = [ib];
  const edges: number[] = [];
  for (let n = ib; n !== ia; ) {
    const p = prev.get(n)!;
    edges.unshift(p.edge);
    nodes.unshift(p.node);
    n = p.node;
  }
  return { nodes: nodes.map((i) => layout.nodes[i].node.id), edges, length: distTo.get(ib)! };
}

/** Connected components of the network as lists of node ids. */
export function components(layout: RoadLayout): string[][] {
  const seen = new Set<number>();
  const out: string[][] = [];
  layout.nodes.forEach((_, start) => {
    if (seen.has(start)) return;
    const stack = [start];
    const comp: string[] = [];
    seen.add(start);
    while (stack.length) {
      const n = stack.pop()!;
      comp.push(layout.nodes[n].node.id);
      for (const arm of layout.nodes[n].arms) {
        const e = layout.edges[arm.edge];
        const other = arm.atStart ? e.to : e.from;
        if (!seen.has(other)) {
          seen.add(other);
          stack.push(other);
        }
      }
    }
    out.push(comp);
  });
  return out;
}

export interface RoadIssue {
  kind: 'dead_end_without_turning_circle' | 'isolated_node' | 'crossing_without_junction' | 'duplicate_edge' | 'disconnected' | 'steep_ramp' | 'short_edge' | 'sharp_angle';
  message: string;
  nodeId?: string;
  edgeIds?: string[];
  at?: [number, number];
}

/** Everything that looks wrong in the network. */
export function checkRoads(layout: RoadLayout, env: WorldEnv = flatEnv): RoadIssue[] {
  const issues: RoadIssue[] = [];
  for (const info of layout.nodes) {
    const id = info.node.id;
    if (info.type === 'isolated') issues.push({ kind: 'isolated_node', nodeId: id, message: `Node "${id}" has no edges` });
    if (info.type === 'end' && info.turningRadius === undefined) {
      const p = info.arms[0].profile;
      // Paths, tracks and rails may simply end; roads for cars need a turning circle or an open end.
      if (p.id === 'autobahn' || p.id === 'bundes') {
        issues.push({
          kind: 'dead_end_without_turning_circle',
          nodeId: id,
          edgeIds: [layout.edges[info.arms[0].edge].edge.id],
          message: `${p.label} ends at node "${id}" without a turning circle (mark the node kind "open" if it continues beyond the map)`,
        });
      }
    }
    if (info.type === 'junction' && info.arms.length >= 2) {
      for (let i = 0; i < info.arms.length; i++) {
        const a = info.arms[i];
        const b = info.arms[(i + 1) % info.arms.length];
        let theta = b.angle - a.angle;
        while (theta <= 0) theta += 2 * Math.PI;
        if (theta < (20 * Math.PI) / 180) {
          issues.push({ kind: 'sharp_angle', nodeId: id, message: `Two edges meet at node "${id}" at only ${Math.round((theta * 180) / Math.PI)} degrees` });
        }
      }
    }
  }
  for (const e of layout.edges) {
    if (e.end - e.start < 1) issues.push({ kind: 'short_edge', edgeIds: [e.edge.id], message: `Edge "${e.edge.id}" is too short for the junctions at its ends` });
    for (const g of steepRampGrades(e, env)) {
      issues.push({ kind: 'steep_ramp', edgeIds: [e.edge.id], message: `A ramp of edge "${e.edge.id}" needs ${(g * 100).toFixed(1)} % grade (max ${(e.profile.maxGrade * 100).toFixed(1)} %): make the edge longer` });
    }
  }
  // Edges that cross without sharing a node (motorway overpasses are made at nodes only), and doubled edges.
  for (let i = 0; i < layout.edges.length; i++) {
    for (let j = i + 1; j < layout.edges.length; j++) {
      const a = layout.edges[i];
      const b = layout.edges[j];
      if ((a.from === b.from && a.to === b.to) || (a.from === b.to && a.to === b.from)) {
        issues.push({ kind: 'duplicate_edge', edgeIds: [a.edge.id, b.edge.id], message: `Edges "${a.edge.id}" and "${b.edge.id}" connect the same two nodes` });
        continue;
      }
      if (a.from === b.from || a.from === b.to || a.to === b.from || a.to === b.to) continue;
      const hit = polylinesCross(a.line, b.line);
      if (hit) {
        issues.push({
          kind: 'crossing_without_junction',
          edgeIds: [a.edge.id, b.edge.id],
          at: hit,
          message: `Edges "${a.edge.id}" and "${b.edge.id}" cross at [${hit[0].toFixed(1)}, ${hit[1].toFixed(1)}] without a common node`,
        });
      }
    }
  }
  const comps = components(layout).filter((c) => c.length > 1 || layout.nodes[layout.nodeIndex.get(c[0])!].arms.length > 0);
  if (comps.length > 1) {
    issues.push({ kind: 'disconnected', message: `The network has ${comps.length} separate parts: ${comps.map((c) => `[${c.slice(0, 4).join(', ')}${c.length > 4 ? ', ...' : ''}]`).join(' ')}` });
  }
  return issues;
}

function polylinesCross(a: readonly P2[], b: readonly P2[]): [number, number] | null {
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) {
      const hit = segmentIntersect(a[i], a[i + 1], b[j], b[j + 1]);
      if (hit) return hit.point;
    }
  }
  return null;
}

// ------------------------------------------------------------------ lane paths

/** A point of a vehicle path: ground position and road surface height. */
export type PathPoint = [x: number, y: number, z: number];

/**
 * The path a vehicle drives along a route of node ids (consecutive nodes must share an edge; gaps are
 * filled with the shortest path), in the given lane (1 = rightmost) with right-hand traffic. Junctions
 * are passed on a smooth curve, roundabouts counter-clockwise (seen from above) around the island, and a
 * U-turn at a turning circle loops around it.
 */
export function lanePath(layout: RoadLayout, env: WorldEnv, route: readonly string[], lane = 1): { points: PathPoint[]; length: number; edges: string[] } {
  if (route.length < 2) throw new Error('A route needs at least two nodes');
  // Expand the route into a chain of (edge, direction).
  const legs: { edge: number; forward: boolean }[] = [];
  const expanded: string[] = [route[0]];
  for (let i = 0; i + 1 < route.length; i++) {
    const a = route[i];
    const b = route[i + 1];
    if (!layout.nodeIndex.has(a)) throw new Error(`Unknown node "${a}"`);
    if (!layout.nodeIndex.has(b)) throw new Error(`Unknown node "${b}"`);
    const direct = layout.edges
      .map((e, index) => ({ e, index }))
      .filter(({ e }) => (layout.nodes[e.from].node.id === a && layout.nodes[e.to].node.id === b) || (layout.nodes[e.from].node.id === b && layout.nodes[e.to].node.id === a))
      .sort((x, y) => x.e.length - y.e.length)[0];
    if (direct) {
      legs.push({ edge: direct.index, forward: layout.nodes[direct.e.from].node.id === a });
      expanded.push(b);
      continue;
    }
    const path = shortestPath(layout, a, b);
    if (!path) throw new Error(`Node "${b}" cannot be reached from "${a}" on the road network`);
    path.edges.forEach((edge, k) => {
      legs.push({ edge, forward: layout.nodes[layout.edges[edge].from].node.id === path.nodes[k] });
      expanded.push(path.nodes[k + 1]);
    });
  }

  // Each leg as an offset polyline between its setbacks, with heights.
  const pieces = legs.map(({ edge, forward }) => {
    const e = layout.edges[edge];
    const offset = laneOffset(e.profile, lane);
    const s0 = e.start;
    const s1 = e.end;
    const n = Math.max(2, Math.ceil((s1 - s0) / 3));
    const stations: number[] = [];
    for (let k = 0; k <= n; k++) stations.push(s0 + ((s1 - s0) * k) / n);
    const base = stations.map((s) => pointAt(e.line, e.cum, s).point);
    const ys = stations.map((s) => edgeElevation(e, env, s));
    const ordered = forward ? base : [...base].reverse();
    const heights = forward ? ys : [...ys].reverse();
    const shifted = offsetPolyline(ordered, offset);
    return shifted.map((p, k): PathPoint => [p[0], heights[k], p[1]]);
  });

  const points: PathPoint[] = [...pieces[0]];
  for (let i = 1; i < pieces.length; i++) {
    const nodeId = expanded[i];
    const info = layout.nodes[layout.nodeIndex.get(nodeId)!];
    const prev = pieces[i - 1];
    const next = pieces[i];
    const a = prev[prev.length - 1];
    const b = next[0];
    const uturn = legs[i].edge === legs[i - 1].edge;
    let connector: PathPoint[];
    if (info.type === 'roundabout' && info.ringRadius) connector = ringPath(info, a, b, info.ringRadius - RING_WIDTH / 2, false);
    else if (uturn && info.turningRadius) connector = ringPath(info, a, b, info.turningRadius - 3, true);
    else {
      // A smooth curve through the corner where the two lane lines meet.
      const da = norm(sub([a[0], a[2]], [prev[prev.length - 2][0], prev[prev.length - 2][2]]));
      const db = norm(sub([next[1][0], next[1][2]], [b[0], b[2]]));
      const hit = lineIntersect([a[0], a[2]], da, [b[0], b[2]], db);
      const control: P2 = hit && hit.t > 0 && hit.u < 0 ? hit.point : [(a[0] + b[0]) / 2, (a[2] + b[2]) / 2];
      const curve = quadBezier([a[0], a[2]], control, [b[0], b[2]], 8);
      connector = curve.map((p, k): PathPoint => [p[0], a[1] + ((b[1] - a[1]) * k) / 8, p[1]]);
    }
    points.push(...connector.slice(1, -1), ...next);
  }
  // Drop repeated points.
  const clean: PathPoint[] = [];
  for (const p of points) {
    const q = clean[clean.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 1e-6) clean.push(p);
  }
  let length = 0;
  for (let i = 1; i < clean.length; i++) length += Math.hypot(clean[i][0] - clean[i - 1][0], clean[i][1] - clean[i - 1][1], clean[i][2] - clean[i - 1][2]);
  return { points: clean, length, edges: legs.map((l) => layout.edges[l.edge].edge.id) };
}

/** From a (arriving) around the node centre with the island on the left (decreasing atan2 angle) to b. */
function ringPath(info: NodeInfo, a: PathPoint, b: PathPoint, radius: number, fullTurn: boolean): PathPoint[] {
  const c = info.pos;
  const a0 = Math.atan2(a[2] - c[1], a[0] - c[0]);
  let a1 = Math.atan2(b[2] - c[1], b[0] - c[0]);
  while (a1 >= a0) a1 -= 2 * Math.PI;
  if (fullTurn && a0 - a1 < Math.PI) a1 -= 2 * Math.PI;
  const steps = Math.max(6, Math.ceil(((a0 - a1) * radius) / 2));
  const out: PathPoint[] = [a];
  for (let k = 1; k < steps; k++) {
    const t = a0 + ((a1 - a0) * k) / steps;
    out.push([c[0] + Math.cos(t) * radius, info.y, c[1] + Math.sin(t) * radius]);
  }
  out.push(b);
  return out;
}
