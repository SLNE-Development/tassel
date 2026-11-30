// Building blocks: closed rows of houses along the outline of a block, around a courtyard (typical
// inner-city Blockrandbebauung), with mitred (clean) corners, roofs, windows and doors.
import type { Vec3 } from '../types';
import { MeshBuilder } from './meshBuilder';
import type { WorldMaterial, WorldPart } from './parts';
import type { BuildingBlock, FacadeStyle } from './types';
import { add, dist, insetPolygon, lerp, maxInset, norm, right, scale, signedArea, sub, type P2 } from './vec2';

interface StyleDef {
  window: [width: number, height: number];
  spacing: number;
  sill: number;
}

export const FACADE_STYLES: Readonly<Record<FacadeStyle, StyleDef>> = {
  altbau: { window: [1.1, 1.8], spacing: 2.6, sill: 0.85 },
  gruenderzeit: { window: [1.2, 2.1], spacing: 2.9, sill: 0.8 },
  nachkrieg: { window: [1.2, 1.4], spacing: 2.5, sill: 0.95 },
  plattenbau: { window: [1.6, 1.4], spacing: 3, sill: 0.9 },
  modern: { window: [2.4, 2.2], spacing: 3.2, sill: 0.4 },
};

const CORNER_CLEAR = 1.3;
const PARCEL = 15;
const DOOR: [number, number] = [1.2, 2.4];
/** Windows stand this far in front of the wall so that they never flicker with it. */
const PANE_OFFSET = 0.05;

/** The block's outline counter-clockwise in (x, z) axes (its inside to the right of each edge). */
export function normalizedOutline(polygon: readonly (readonly [number, number])[]): [number, number][] {
  const pts = polygon.map((p): [number, number] => [p[0], p[1]]);
  return signedArea(pts) > 0 ? pts : pts.reverse();
}

/** The courtyard outline of a block, or null when it has none (or the block is too small for one). */
export function courtyardOf(block: BuildingBlock): [number, number][] | null {
  if (!block.courtyard) return null;
  const inner = insetPolygon(normalizedOutline(block.polygon), block.depth);
  if (!inner || Math.abs(signedArea(inner)) < 16) return null;
  return inner;
}

/** Deterministic 0..2 pick for a parcel. */
const pick3 = (a: number, b: number) => Math.abs(Math.round(a * 7 + b * 13)) % 3;

export function buildingParts(block: BuildingBlock, groundAt: (x: number, z: number) => number): WorldPart[] {
  const outer = normalizedOutline(block.polygon);
  const inner = courtyardOf(block);
  const style = FACADE_STYLES[block.facadeStyle];
  const ground = Math.min(...outer.map((p) => groundAt(p[0], p[1])));
  const base = ground - 0.3;
  const floor0 = ground;
  const height = block.floors * block.floorHeight;
  const top = floor0 + height;
  const facades = [new MeshBuilder(), new MeshBuilder(), new MeshBuilder()];
  const roof = new MeshBuilder();
  const windows = new MeshBuilder();
  const doors = new MeshBuilder();
  let windowCount = 0;
  let doorCount = 0;

  /** A rectangle on the wall plane of edge a->b (outward normal n), from t0..t1 along the edge and y0..y1. */
  const pane = (b: MeshBuilder, a: P2, e: P2, n: P2, t0: number, t1: number, y0: number, y1: number) => {
    const d = norm(sub(e, a));
    const off = scale(n, PANE_OFFSET);
    const p0 = add(add(a, scale(d, t0)), off);
    const p1 = add(add(a, scale(d, t1)), off);
    b.polygon(
      [
        [p0[0], y0, p0[1]],
        [p1[0], y0, p1[1]],
        [p1[0], y1, p1[1]],
        [p0[0], y1, p0[1]],
      ],
      [n[0], 0, n[1]],
    );
  };

  /** Walls, windows and (street side) doors of one facade edge. */
  const facade = (a: P2, e: P2, n: P2, street: boolean, edgeIndex: number) => {
    const length = dist(a, e);
    if (length < 0.1) return;
    // Parcels along the street give the row its rhythm of house colours.
    const parcels = street ? Math.max(1, Math.round(length / PARCEL)) : 1;
    for (let k = 0; k < parcels; k++) {
      const p0 = lerp(a, e, k / parcels);
      const p1 = lerp(a, e, (k + 1) / parcels);
      const mat = street ? pick3(edgeIndex, k) : 0;
      facades[mat].polygon(
        [
          [p0[0], base, p0[1]],
          [p1[0], base, p1[1]],
          [p1[0], top, p1[1]],
          [p0[0], top, p0[1]],
        ],
        [n[0], 0, n[1]],
      );
      if (street) {
        const mid = (length * (k + 0.5)) / parcels;
        if (mid - DOOR[0] / 2 > CORNER_CLEAR && mid + DOOR[0] / 2 < length - CORNER_CLEAR) {
          pane(doors, a, e, n, mid - DOOR[0] / 2, mid + DOOR[0] / 2, floor0, floor0 + DOOR[1]);
          doorCount++;
        }
      }
    }
    const [ww, wh] = style.window;
    const usable = length - 2 * CORNER_CLEAR;
    const count = Math.floor((usable + style.spacing - ww) / style.spacing);
    if (count < 1) return;
    const first = CORNER_CLEAR + (usable - (count - 1) * style.spacing - ww) / 2;
    const doorCentres = street ? Array.from({ length: parcels }, (_, k) => (length * (k + 0.5)) / parcels) : [];
    for (let f = 0; f < block.floors; f++) {
      const y0 = floor0 + f * block.floorHeight + style.sill;
      const y1 = Math.min(y0 + wh, floor0 + (f + 1) * block.floorHeight - 0.25);
      for (let w = 0; w < count; w++) {
        const t0 = first + w * style.spacing;
        if (f === 0 && doorCentres.some((c) => t0 < c + DOOR[0] / 2 + 0.3 && t0 + ww > c - DOOR[0] / 2 - 0.3)) continue;
        pane(windows, a, e, n, t0, t0 + ww, y0, y1);
        windowCount++;
      }
    }
  };

  outer.forEach((a, i) => {
    const e = outer[(i + 1) % outer.length];
    // Outward normal: the inside is to the right of a counter-clockwise edge.
    const n = scale(right(norm(sub(e, a))), -1);
    facade(a, e, n, true, i);
  });
  inner?.forEach((a, i) => {
    const e = inner[(i + 1) % inner.length];
    // Courtyard walls face into the courtyard (the inside of the inner outline).
    const n = right(norm(sub(e, a)));
    facade(a, e, n, false, i);
  });

  // Roof.
  const up = (pts: readonly P2[], ys: readonly number[]): Vec3[] => pts.map((p, i) => [p[0], ys[i], p[1]]);
  const quadRing = (a: readonly P2[], ya: number, b: readonly P2[], yb: number) => {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length;
      roof.polygon(up([a[i], a[j], b[j], b[i]], [ya, ya, yb, yb]), [0, 1, 0]);
    }
  };
  let roofMaterial: WorldMaterial = 'roof_tile';
  if (block.roof === 'flat') {
    roofMaterial = 'roof_flat';
    if (inner) quadRing(outer, top, inner, top);
    else roof.flat(outer, top);
  } else {
    const pitch = ((block.roof === 'gable' ? 40 : 30) * Math.PI) / 180;
    if (inner) {
      const ridge = insetPolygon(outer, block.depth / 2) ?? inner;
      const ridgeY = top + (block.depth / 2) * Math.tan(pitch);
      quadRing(outer, top, ridge, ridgeY);
      quadRing(ridge, ridgeY, inner, top);
    } else {
      // A solid block: slopes up to its (nearly collapsed) innermost outline, i.e. a hip roof.
      const m = maxInset(outer) * 0.98;
      const cap = insetPolygon(outer, m);
      const ridgeY = top + m * Math.tan(pitch);
      if (cap) {
        quadRing(outer, top, cap, ridgeY);
        roof.flat(cap, ridgeY);
      } else roof.flat(outer, top);
    }
  }

  const id = block.id;
  const meta = { block: id, floors: block.floors, height: Math.round(height * 100) / 100, facadeStyle: block.facadeStyle, roof: block.roof, courtyard: inner !== null };
  const parts: WorldPart[] = [];
  facades.forEach((b, k) => {
    if (!b.isEmpty()) {
      parts.push({ name: `Häuserzeile ${id}${k ? ` ${k + 1}` : ''}`, kind: 'building', material: `facade_${block.facadeStyle}_${k + 1}` as WorldMaterial, mesh: b.build(), meta: { ...meta, part: 'walls' }, group: 'buildings' });
    }
  });
  parts.push({ name: `Dach ${id}`, kind: 'building', material: roofMaterial, mesh: roof.build(), meta: { ...meta, part: 'roof' }, group: 'buildings' });
  if (windowCount > 0) parts.push({ name: `Fenster ${id}`, kind: 'building', material: 'glass', mesh: windows.build(), meta: { ...meta, part: 'windows', count: windowCount }, group: 'buildings' });
  if (doorCount > 0) parts.push({ name: `Türen ${id}`, kind: 'building', material: 'door', mesh: doors.build(), meta: { ...meta, part: 'doors', count: doorCount }, group: 'buildings' });
  return parts;
}
