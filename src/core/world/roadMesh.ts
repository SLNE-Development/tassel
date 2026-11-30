// Meshes of a laid-out road network: carriageways, sidewalks with kerbs and kerb ramps, markings,
// junction polygons, turning circles, roundabouts, bridges with piers and parapets, and motorway ramps.
import type { Vec3 } from '../types';
import { MeshBuilder } from './meshBuilder';
import type { WorldPart } from './parts';
import { ROAD_PROFILES, type RoadProfile } from './profiles';
import {
  DECK,
  edgeElevation,
  RAMP_WIDTH,
  RING_WIDTH,
  ROAD_LIFT,
  type Arm,
  type EdgeInfo,
  type NodeInfo,
  type RoadLayout,
  type WorldEnv,
} from './roads';
import {
  add,
  cumulative,
  lineIntersect,
  pointAt,
  quadBezier,
  right,
  scale,
  sub,
  vertexFrames,
  type P2,
} from './vec2';

export const KERB = 0.15;
/** Height of a lowered kerb at a crossing. */
const KERB_LOW = 0.03;
const MARK = 0.02;
const MARK_WIDTH = 0.12;
const CROSSING_LENGTH = 4;
const PARAPET = 1.1;

/** Whether the arm gets a zebra crossing (urban roads at junctions of three or more arms). */
export function hasCrossing(info: NodeInfo, arm: Arm): boolean {
  return info.type === 'junction' && info.arms.length >= 3 && arm.profile.crossings && arm.profile.sidewalk > 0;
}

/** Interval [a, b] (distances along the edge) of the crossings at the edge's ends. */
function crossingIntervals(layout: RoadLayout, e: EdgeInfo): [number, number][] {
  const out: [number, number][] = [];
  const ends: [NodeInfo, boolean][] = [
    [layout.nodes[e.from], true],
    [layout.nodes[e.to], false],
  ];
  for (const [info, atStart] of ends) {
    const arm = info.arms.find((a) => layoutEdge(layout, a) === e && a.atStart === atStart);
    if (!arm || !hasCrossing(info, arm)) continue;
    if (atStart) out.push([e.start + 0.5, e.start + 0.5 + CROSSING_LENGTH]);
    else out.push([e.end - 0.5 - CROSSING_LENGTH, e.end - 0.5]);
  }
  return out;
}

const layoutEdge = (layout: RoadLayout, arm: Arm) => layout.edges[arm.edge];

/** Kerb height along an edge: lowered at crossings with 1 m transitions. */
function kerbHeight(crossings: readonly [number, number][], s: number): number {
  let h = KERB;
  for (const [a, b] of crossings) {
    if (s >= a && s <= b) h = KERB_LOW;
    else if (s > a - 1 && s < a) h = Math.min(h, KERB_LOW + (KERB - KERB_LOW) * (a - s));
    else if (s > b && s < b + 1) h = Math.min(h, KERB_LOW + (KERB - KERB_LOW) * (s - b));
  }
  return h;
}

/** Station distances along an edge: regular steps plus the given break points. */
function stations(e: EdgeInfo, breaks: readonly number[]): number[] {
  const step = e.line.length > 2 || e.bridges.length > 0 || e.overpass.some((o) => o > 0) ? 3 : 5;
  const set = new Set<number>();
  const n = Math.max(1, Math.ceil((e.end - e.start) / step));
  for (let k = 0; k <= n; k++) set.add(e.start + ((e.end - e.start) * k) / n);
  for (const b of breaks) if (b > e.start && b < e.end) set.add(b);
  return [...set].sort((a, b) => a - b);
}

interface Section {
  s: number[];
  pts: [number, number][];
  frames: { dir: [number, number]; miter: number }[];
  y: number[];
}

function section(e: EdgeInfo, env: WorldEnv, breaks: readonly number[]): Section {
  const s = stations(e, breaks);
  const pts = s.map((d) => pointAt(e.line, e.cum, d).point);
  const frames = vertexFrames(pts);
  return { s, pts, frames, y: s.map((d) => edgeElevation(e, env, d)) };
}

/** Points of a section moved sideways (positive = right of from->to) at heights y + dy. */
function offsetAt(sec: Section, offset: number, dy: number | ((i: number) => number) = 0): Vec3[] {
  return sec.pts.map((p, i) => {
    const { dir, miter } = sec.frames[i];
    const q = add(p, scale(right(dir), offset * miter));
    return [q[0], sec.y[i] + (typeof dy === 'number' ? dy : dy(i)), q[1]];
  });
}

/** Ribbon along a section between two offsets (a < b), facing up. */
function ribbon(b: MeshBuilder, sec: Section, a: number, c: number, dy: number | ((i: number) => number) = 0): void {
  b.strip(offsetAt(sec, a, dy), offsetAt(sec, c, dy));
}

/** A solid line at `offset`. */
function solidLine(b: MeshBuilder, sec: Section, offset: number, width: number): void {
  ribbon(b, sec, offset - width / 2, offset + width / 2, MARK);
}

/** Dashes of a line at `offset`, keeping `margin` meters free at both ends (by the line's own arc length). */
function dashes(b: MeshBuilder, sec: Section, offset: number, width: number, dash: number, gap: number, margin: number): void {
  const line = offsetAt(sec, offset, MARK);
  const flat = line.map((p): [number, number] => [p[0], p[2]]);
  const cum = cumulative(flat);
  const total = cum[cum.length - 1];
  const yAt = (s: number) => {
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const t = cum[i + 1] > cum[i] ? (s - cum[i]) / (cum[i + 1] - cum[i]) : 0;
    return line[i][1] + (line[i + 1][1] - line[i][1]) * t;
  };
  const start = margin;
  const end = total - margin;
  for (let s = start; s + dash <= end; s += dash + gap) {
    const a = pointAt(flat, cum, s);
    const c = pointAt(flat, cum, s + dash);
    const ra = scale(right(a.dir), width / 2);
    const rc = scale(right(c.dir), width / 2);
    const ya = yAt(s);
    const yc = yAt(s + dash);
    b.polygon(
      [
        [a.point[0] - ra[0], ya, a.point[1] - ra[1]],
        [a.point[0] + ra[0], ya, a.point[1] + ra[1]],
        [c.point[0] + rc[0], yc, c.point[1] + rc[1]],
        [c.point[0] - rc[0], yc, c.point[1] - rc[1]],
      ],
      [0, 1, 0],
    );
  }
}

function edgeParts(layout: RoadLayout, env: WorldEnv, e: EdgeInfo): WorldPart[] {
  const p = e.profile;
  const hw = p.width / 2;
  const crossings = crossingIntervals(layout, e);
  const breaks = crossings.flatMap(([a, c]) => [a - 1, a, c, c + 1]);
  for (const br of e.bridges) breaks.push(br.s0, br.s1);
  const sec = section(e, env, breaks);
  const meta = { edge: e.edge.id, profile: p.id, from: e.edge.from, to: e.edge.to };
  const parts: WorldPart[] = [];
  const surface = new MeshBuilder();
  const marking = new MeshBuilder();
  const name = `${p.label} ${e.edge.id}`;

  if (p.id === 'gleis') {
    ribbon(surface, sec, -1.6, 1.6, 0.3);
    surface.strip(offsetAt(sec, -2.3), offsetAt(sec, -1.6, 0.3));
    surface.strip(offsetAt(sec, 1.6, 0.3), offsetAt(sec, 2.3));
    const rails = new MeshBuilder();
    const gauge = 1.435 / 2 + 0.035;
    for (const side of [-1, 1]) {
      const inner = offsetAt(sec, side * gauge - 0.035, 0.47);
      const outer = offsetAt(sec, side * gauge + 0.035, 0.47);
      rails.strip(inner, outer);
      const flat = (pts: Vec3[]) => pts.map((q): [number, number] => [q[0], q[2]]);
      rails.wall(flat(inner), inner.map((q) => q[1] - 0.15), inner.map((q) => q[1]), -1);
      rails.wall(flat(outer), outer.map((q) => q[1] - 0.15), outer.map((q) => q[1]), 1);
    }
    // Sleepers every 0.65 m.
    const flatLine = sec.pts;
    const cum = cumulative(flatLine);
    for (let s = 0.3; s < cum[cum.length - 1]; s += 0.65) {
      const { point, dir } = pointAt(flatLine, cum, s);
      const r = right(dir);
      const y = sec.y[0] + (sec.y[sec.y.length - 1] - sec.y[0]) * (s / cum[cum.length - 1]) + 0.32;
      const fwd = scale(dir, 0.12);
      const across = scale(r, 1.3);
      rails.polygon(
        [add(add(point, across), fwd), add(sub(point, across), fwd), sub(sub(point, across), fwd), sub(add(point, across), fwd)].map((q): Vec3 => [q[0], y, q[1]]),
        [0, 1, 0],
      );
    }
    parts.push({ name: `Gleis ${e.edge.id}`, kind: 'road', material: 'rail', mesh: rails.build(), meta: { ...meta, part: 'rails' }, group: 'roads' });
  } else {
    ribbon(surface, sec, -hw, hw);
  }
  parts.push({ name, kind: 'road', material: p.surface, mesh: surface.build(), meta: { ...meta, part: 'surface' }, group: 'roads' });

  // Sidewalks with kerbs (lowered at crossings: kerb ramps).
  if (p.sidewalk > 0) {
    const walk = new MeshBuilder();
    const kerb = (i: number) => kerbHeight(crossings, sec.s[i]);
    for (const side of [-1, 1] as const) {
      const inner = offsetAt(sec, side * hw, kerb);
      const outer = offsetAt(sec, side * (hw + p.sidewalk), kerb);
      if (side === 1) walk.strip(inner, outer);
      else walk.strip(outer, inner);
      const flat = (pts: Vec3[]) => pts.map((q): [number, number] => [q[0], q[2]]);
      walk.wall(flat(inner), sec.y, inner.map((q) => q[1]), side === 1 ? -1 : 1);
      walk.wall(flat(outer), sec.y.map((y) => y - 0.4), outer.map((q) => q[1]), side);
    }
    const ramps = crossings.length * 2;
    parts.push({ name: `Gehweg ${e.edge.id}`, kind: 'sidewalk', material: 'sidewalk', mesh: walk.build(), meta: { ...meta, kerbRamps: ramps }, group: 'roads' });
  }

  // Markings.
  if (p.centerLine === 'dashed') dashes(marking, sec, 0, MARK_WIDTH, 3, 6, 1);
  else if (p.centerLine === 'solid') solidLine(marking, sec, 0, MARK_WIDTH);
  if (p.id === 'autobahn') {
    for (const side of [-1, 1]) {
      const inner = p.median / 2;
      solidLine(marking, sec, side * (inner + 0.15), 0.15);
      dashes(marking, sec, side * (inner + p.laneWidth), 0.15, 6, 12, 1);
      solidLine(marking, sec, side * (inner + 2 * p.laneWidth + 0.15), 0.25);
    }
    const median = new MeshBuilder();
    ribbon(median, sec, -(p.median / 2 - 0.5), p.median / 2 - 0.5, 0.1);
    parts.push({ name: `Mittelstreifen ${e.edge.id}`, kind: 'road', material: 'island', mesh: median.build(), meta: { ...meta, part: 'median' }, group: 'roads' });
  } else if (p.edgeLines) {
    for (const side of [-1, 1]) solidLine(marking, sec, side * (hw - 0.3), 0.15);
  }
  if (!marking.isEmpty()) parts.push({ name: `Markierung ${e.edge.id}`, kind: 'marking', material: 'marking', mesh: marking.build(), meta: { ...meta, part: 'lines' }, group: 'roads' });

  // Bridges: deck, parapets and piers wherever the road runs clearly above the ground.
  const bridge = bridgeMesh(e, env, sec);
  if (bridge) {
    parts.push({
      name: `Brücke ${e.edge.id}`,
      kind: 'bridge',
      material: 'concrete',
      mesh: bridge.build(),
      meta: { ...meta, clearance: layout.clearance, over: e.bridges.flatMap((b) => b.waterIds).join(',') || 'road' },
      group: 'roads',
    });
  }
  return parts;
}

function bridgeMesh(e: EdgeInfo, env: WorldEnv, sec: Section): MeshBuilder | null {
  const p = e.profile;
  const half = (p.id === 'gleis' ? 2.3 : p.width / 2 + p.sidewalk) + 0.3;
  const elevated = sec.pts.map((q, i) => sec.y[i] - env.groundAt(q[0], q[1]) > 1.5);
  if (!elevated.some(Boolean)) return null;
  const b = new MeshBuilder();
  let i = 0;
  while (i < elevated.length) {
    if (!elevated[i]) {
      i++;
      continue;
    }
    const a = Math.max(0, i - 1);
    let j = i;
    while (j + 1 < elevated.length && elevated[j + 1]) j++;
    const c = Math.min(elevated.length - 1, j + 1);
    const span: Section = { s: sec.s.slice(a, c + 1), pts: sec.pts.slice(a, c + 1), frames: sec.frames.slice(a, c + 1), y: sec.y.slice(a, c + 1) };
    const under = (k: number) => -DECK + 0 * k;
    // Underside, fascias and parapets.
    b.strip(offsetAt(span, half, -DECK), offsetAt(span, -half, -DECK), [0, -1, 0]);
    for (const side of [-1, 1] as const) {
      const outer = offsetAt(span, side * half);
      const inner = offsetAt(span, side * (half - 0.3));
      const flat = (pts: Vec3[]) => pts.map((q): [number, number] => [q[0], q[2]]);
      b.wall(flat(outer), outer.map((q) => q[1] - DECK), outer.map((q) => q[1] + PARAPET), side);
      b.wall(flat(inner), inner.map((q) => q[1] + KERB), inner.map((q) => q[1] + PARAPET), side === 1 ? -1 : 1);
      b.strip(
        side === 1 ? offsetAt(span, side * (half - 0.3), PARAPET) : offsetAt(span, side * half, PARAPET),
        side === 1 ? offsetAt(span, side * half, PARAPET) : offsetAt(span, side * (half - 0.3), PARAPET),
      );
    }
    // Piers at both ends and about every 30 m.
    const cum = cumulative(span.pts);
    const length = cum[cum.length - 1];
    const count = Math.max(1, Math.round(length / 30));
    for (let k = 0; k <= count; k++) {
      const s = Math.min(length - 0.8, Math.max(0.8, (length * k) / count));
      const { point, dir } = pointAt(span.pts, cum, s);
      let idx = 0;
      while (idx < cum.length - 2 && cum[idx + 1] < s) idx++;
      const top = span.y[idx] - DECK;
      const bottom = Math.min(env.bedAt(point[0], point[1]), env.groundAt(point[0], point[1])) - 0.5;
      if (top - bottom < 0.5) continue;
      const r = scale(right(dir), half - 1);
      const f = scale(dir, 0.6);
      b.prism([add(add(point, r), f), add(sub(point, r), f), sub(sub(point, r), f), sub(add(point, r), f)], bottom, top);
    }
    i = j + 1;
  }
  return b;
}

/** Where an arm's own cross section starts: centre point, direction away from the node, and height. */
function armEnd(layout: RoadLayout, env: WorldEnv, arm: Arm): { c: [number, number]; d: [number, number]; y: number; hw: number; sw: number } {
  const e = layout.edges[arm.edge];
  const s = arm.atStart ? e.start : e.end;
  const at = pointAt(e.line, e.cum, s);
  const d = arm.atStart ? at.dir : scale(at.dir, -1);
  return { c: at.point, d, y: edgeElevation(e, env, s), hw: arm.profile.width / 2, sw: arm.profile.sidewalk };
}

/** Interior points of the kerb curve from P (on a line along dP) to Q (along dQ): rounded when the lines meet behind both. */
function fillet(P: P2, dP: P2, Q: P2, dQ: P2): [number, number][] {
  const hit = lineIntersect(P, dP, Q, dQ);
  if (!hit || hit.t >= 0 || hit.u >= 0 || hit.t < -60 || hit.u < -60) return [];
  return quadBezier(P, hit.point, Q, 8).slice(1, -1);
}

/** Junction surface, sidewalk corners and zebra crossings of a set of arms meeting at a node. */
function junctionParts(layout: RoadLayout, env: WorldEnv, info: NodeInfo, arms: readonly Arm[], suffix = ''): WorldPart[] {
  const n = arms.length;
  if (n < 2) return [];
  const ends = arms.map((a) => armEnd(layout, env, a));
  const poly: [number, number][] = [];
  const heights: number[] = [];
  const walk = new MeshBuilder();
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = ends[i];
    const b = ends[j];
    const L = sub(a.c, scale(right(a.d), a.hw));
    const R = add(a.c, scale(right(a.d), a.hw));
    const Lj = sub(b.c, scale(right(b.d), b.hw));
    poly.push(L, R);
    heights.push(a.y, a.y);
    const inner = fillet(R, a.d, Lj, b.d);
    inner.forEach((q, k) => {
      poly.push(q);
      heights.push(a.y + ((b.y - a.y) * (k + 1)) / (inner.length + 1));
    });
    // Sidewalk corner between the two arms.
    const swA = a.sw;
    const swB = b.sw;
    if (swA > 0 || swB > 0) {
      const Ro = add(R, scale(right(a.d), swA));
      const Lo = sub(Lj, scale(right(b.d), swB));
      const outer = fillet(Ro, a.d, Lo, b.d);
      const ring = [R, Ro, ...outer, Lo, Lj, ...[...inner].reverse()];
      const ys = ring.map((_, k) => (k <= outer.length + 1 ? a.y : b.y) + KERB);
      walk.polygon(
        ring.map((q, k): Vec3 => [q[0], ys[k], q[1]]),
        [0, 1, 0],
      );
      const kerbLine = [R, ...inner, Lj];
      for (let k = 0; k + 1 < kerbLine.length; k++) {
        const q0 = kerbLine[k];
        const q1 = kerbLine[k + 1];
        const mid: P2 = [(q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2];
        const towards = sub(info.pos, mid);
        const y0 = a.y + ((b.y - a.y) * k) / (kerbLine.length - 1);
        const y1 = a.y + ((b.y - a.y) * (k + 1)) / (kerbLine.length - 1);
        walk.polygon(
          [
            [q0[0], y0, q0[1]],
            [q1[0], y1, q1[1]],
            [q1[0], y1 + KERB, q1[1]],
            [q0[0], y0 + KERB, q0[1]],
          ],
          [towards[0], 0, towards[1]],
        );
      }
    }
  }
  const surface = new MeshBuilder();
  surface.draped(poly, heights);
  const id = info.node.id;
  const meta = { node: id, arms: n, junction: info.type };
  const parts: WorldPart[] = [
    { name: `Kreuzung ${id}${suffix}`, kind: 'road', material: arms[0].profile.surface === 'asphalt' ? 'asphalt' : arms[0].profile.surface, mesh: surface.build(), meta: { ...meta, part: 'junction' }, group: 'roads' },
  ];
  if (!walk.isEmpty()) parts.push({ name: `Gehwegecken ${id}${suffix}`, kind: 'sidewalk', material: 'sidewalk', mesh: walk.build(), meta: { ...meta, part: 'corners' }, group: 'roads' });

  // Zebra crossings on the arms (urban junctions).
  const zebra = new MeshBuilder();
  let count = 0;
  arms.forEach((arm, i) => {
    if (!hasCrossing(info, arm)) return;
    const { c, d, y, hw } = ends[i];
    count++;
    const r = right(d);
    for (let x = -hw + 0.6; x + 0.5 <= hw - 0.4; x += 1) {
      const q0 = add(add(c, scale(d, 0.5)), scale(r, x));
      const q1 = add(q0, scale(d, CROSSING_LENGTH));
      const w = scale(r, 0.5);
      zebra.polygon(
        [q0, add(q0, w), add(q1, w), q1].map((q): Vec3 => [q[0], y + MARK, q[1]]),
        [0, 1, 0],
      );
    }
  });
  if (count > 0) parts.push({ name: `Zebrastreifen ${id}${suffix}`, kind: 'marking', material: 'marking', mesh: zebra.build(), meta: { ...meta, part: 'zebra', crossings: count }, group: 'roads' });
  return parts;
}

const circlePoint = (c: P2, r: number, a: number): [number, number] => [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r];

function turningCircleParts(layout: RoadLayout, env: WorldEnv, info: NodeInfo): WorldPart[] {
  const R = info.turningRadius!;
  const arm = info.arms[0];
  const { c, d, y, hw, sw } = armEnd(layout, env, arm);
  const Rc = add(c, scale(right(d), hw));
  const Lc = sub(c, scale(right(d), hw));
  const center = info.pos;
  const aR = Math.atan2(Rc[1] - center[1], Rc[0] - center[0]);
  let aL = Math.atan2(Lc[1] - center[1], Lc[0] - center[0]);
  while (aL <= aR) aL += 2 * Math.PI;
  const steps = 28;
  const arc = (r: number, from: number, to: number) => Array.from({ length: steps - 1 }, (_, k) => circlePoint(center, r, from + ((to - from) * (k + 1)) / steps));
  const surface = new MeshBuilder();
  surface.flat([Lc, Rc, ...arc(R, aR, aL)], y);
  const id = info.node.id;
  const meta = { node: id, edge: layout.edges[arm.edge].edge.id, profile: arm.profile.id, part: 'turning_circle', radius: R };
  const parts: WorldPart[] = [{ name: `Wendehammer ${id}`, kind: 'road', material: arm.profile.surface, mesh: surface.build(), meta, group: 'roads' }];
  if (sw > 0) {
    const Ro = add(Rc, scale(right(d), sw));
    const Lo = sub(Lc, scale(right(d), sw));
    const aRo = Math.atan2(Ro[1] - center[1], Ro[0] - center[0]);
    let aLo = Math.atan2(Lo[1] - center[1], Lo[0] - center[0]);
    while (aLo <= aRo) aLo += 2 * Math.PI;
    const walk = new MeshBuilder();
    const inner = arc(R, aR, aL);
    walk.flat([Rc, Ro, ...arc(R + sw, aRo, aLo), Lo, Lc, ...[...inner].reverse()], y + KERB);
    const kerbLine = [Rc, ...inner, Lc];
    // The arc runs counter-clockwise in atan2 terms, so the carriageway (the centre) is on its right.
    walk.wall(kerbLine, kerbLine.map(() => y), kerbLine.map(() => y + KERB), 1);
    parts.push({ name: `Gehweg Wendehammer ${id}`, kind: 'sidewalk', material: 'sidewalk', mesh: walk.build(), meta, group: 'roads' });
  }
  return parts;
}

function roundaboutParts(layout: RoadLayout, env: WorldEnv, info: NodeInfo): WorldPart[] {
  const R = info.ringRadius!;
  const r = R - RING_WIDTH;
  const c = info.pos;
  const y = info.y;
  const id = info.node.id;
  const segments = 64;
  const ring = new MeshBuilder();
  const outerPts: Vec3[] = [];
  const innerPts: Vec3[] = [];
  for (let k = 0; k <= segments; k++) {
    const a = (2 * Math.PI * k) / segments;
    const o = circlePoint(c, R, a);
    const i = circlePoint(c, r, a);
    outerPts.push([o[0], y, o[1]]);
    innerPts.push([i[0], y, i[1]]);
  }
  ring.strip(innerPts, outerPts);
  const island = new MeshBuilder();
  const islandPoly = Array.from({ length: segments }, (_, k) => circlePoint(c, r, (2 * Math.PI * k) / segments));
  island.flat(islandPoly, y + KERB);
  const closed = [...islandPoly, islandPoly[0]];
  island.wall(closed, closed.map(() => y), closed.map(() => y + KERB), -1);
  const sw = Math.max(0, ...info.arms.map((a) => a.profile.sidewalk));
  const walk = new MeshBuilder();
  const gaps: { a: number; inner: number; outer: number }[] = [];
  for (const arm of info.arms) {
    const end = armEnd(layout, env, arm);
    const Rc = add(end.c, scale(right(end.d), end.hw));
    const Lc = sub(end.c, scale(right(end.d), end.hw));
    const phi = arm.angle;
    const delta = Math.asin(Math.min(0.95, (end.hw + 1.5) / R));
    const pts: [number, number][] = [Lc, Rc];
    for (let k = 0; k <= 6; k++) pts.push(circlePoint(c, R, phi + delta - (2 * delta * k) / 6));
    ring.draped(pts, [end.y, end.y, ...pts.slice(2).map(() => y)]);
    const deltaOuter = Math.asin(Math.min(0.95, (end.hw + 1.5 + sw) / (R + sw)));
    gaps.push({ a: phi, inner: delta, outer: deltaOuter });
    if (sw > 0 && end.sw > 0) {
      for (const side of [1, -1] as const) {
        const corner = side === 1 ? Rc : Lc;
        const cornerOuter = add(corner, scale(right(end.d), side * end.sw));
        walk.flat([corner, cornerOuter, circlePoint(c, R + sw, phi + side * deltaOuter), circlePoint(c, R, phi + side * delta)], y + KERB);
      }
    }
  }
  if (sw > 0) {
    gaps.sort((p, q) => p.a - q.a);
    for (let k = 0; k < gaps.length; k++) {
      const g = gaps[k];
      const h = gaps[(k + 1) % gaps.length];
      let end = h.a - h.inner;
      let endOuter = h.a - h.outer;
      while (end <= g.a + g.inner) end += 2 * Math.PI;
      while (endOuter <= g.a + g.outer) endOuter += 2 * Math.PI;
      const n = Math.max(2, Math.ceil(((end - g.a) * R) / 3));
      const inner = Array.from({ length: n + 1 }, (_, i) => circlePoint(c, R, g.a + g.inner + ((end - g.a - g.inner) * i) / n));
      const outer = Array.from({ length: n + 1 }, (_, i) => circlePoint(c, R + sw, g.a + g.outer + ((endOuter - g.a - g.outer) * i) / n));
      walk.strip(
        inner.map((q): Vec3 => [q[0], y + KERB, q[1]]),
        outer.map((q): Vec3 => [q[0], y + KERB, q[1]]),
      );
      walk.wall(inner, inner.map(() => y), inner.map(() => y + KERB), 1);
    }
  }
  const meta = { node: id, part: 'roundabout', radius: R, arms: info.arms.length };
  const parts: WorldPart[] = [
    { name: `Kreisverkehr ${id}`, kind: 'road', material: 'asphalt', mesh: ring.build(), meta, group: 'roads' },
    { name: `Kreisel-Insel ${id}`, kind: 'road', material: 'island', mesh: island.build(), meta: { ...meta, part: 'island' }, group: 'roads' },
  ];
  if (!walk.isEmpty()) parts.push({ name: `Gehweg Kreisverkehr ${id}`, kind: 'sidewalk', material: 'sidewalk', mesh: walk.build(), meta, group: 'roads' });
  return parts;
}

function rampParts(layout: RoadLayout, env: WorldEnv): WorldPart[] {
  return layout.ramps.map((ramp, k) => {
    const pts = ramp.line;
    const frames = vertexFrames(pts);
    const y = pts.map((q) => env.groundAt(q[0], q[1]) + ROAD_LIFT + 0.01);
    const sec: Section = { s: cumulative(pts), pts, frames, y };
    const b = new MeshBuilder();
    ribbon(b, sec, -RAMP_WIDTH / 2, RAMP_WIDTH / 2);
    const node = layout.nodes[ramp.node].node.id;
    return {
      name: `Anschlussstelle ${node} Rampe ${k + 1}`,
      kind: 'road' as const,
      material: 'asphalt' as const,
      mesh: b.build(),
      meta: { node, part: 'ramp', motorwayEdge: layout.edges[ramp.motorwayEdge].edge.id, roadEdge: layout.edges[ramp.roadEdge].edge.id },
      group: 'roads' as const,
    };
  });
}

/** Every mesh of the road network. */
export function roadParts(layout: RoadLayout, env: WorldEnv): WorldPart[] {
  const parts: WorldPart[] = [];
  for (const e of layout.edges) if (e.end - e.start > 0.05) parts.push(...edgeParts(layout, env, e));
  for (const info of layout.nodes) {
    if (info.type === 'junction') parts.push(...junctionParts(layout, env, info, info.arms));
    else if (info.type === 'end' && info.turningRadius !== undefined) parts.push(...turningCircleParts(layout, env, info));
    else if (info.type === 'roundabout') parts.push(...roundaboutParts(layout, env, info));
    else if (info.type === 'motorway') {
      const motor = info.arms.filter((a) => a.profile.id === 'autobahn');
      const minor = info.arms.filter((a) => a.profile.id !== 'autobahn');
      parts.push(...junctionParts(layout, env, info, motor, ' (Autobahn)'));
      parts.push(...junctionParts(layout, env, info, minor));
    }
  }
  parts.push(...rampParts(layout, env));
  return parts.filter((p) => p.mesh.faces.length > 0);
}

export { ROAD_PROFILES };
export type { RoadProfile };
