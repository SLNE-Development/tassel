// GeoJSON reading for map sets: FeatureCollection / Feature / bare geometries (RFC 7946) to a flat list of
// named features. Untrusted input: everything is checked, malformed parts are skipped with a warning.
import type { MapFeatureKind } from '../sets/types';
import type { LonLat } from './projection';

export interface GeoPolygon {
  /** Outer ring first, then holes; [lon, lat] pairs. */
  readonly rings: readonly (readonly LonLat[])[];
}

export interface GeoFeature {
  readonly name: string;
  readonly kind: MapFeatureKind;
  /** Areas (Polygon / MultiPolygon). */
  readonly polygons: readonly GeoPolygon[];
  /** Lines (LineString / MultiLineString), e.g. rivers. */
  readonly lines: readonly (readonly LonLat[])[];
  /** Points (Point / MultiPoint), e.g. cities. */
  readonly points: readonly LonLat[];
  readonly properties: Readonly<Record<string, unknown>>;
}

export interface GeoReadResult {
  features: GeoFeature[];
  warnings: string[];
}

/** Property names tried for a feature's name, in this order, when none is given. */
const NAME_KEYS = ['name', 'NAME', 'name_de', 'NAME_DE', 'GEN', 'gen', 'NAME_1', 'NAME_2', 'NAME_3', 'name_en', 'NAME_EN', 'admin', 'ADMIN', 'title', 'id'];

const isPosition = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number' && Number.isFinite(value[0]) && Number.isFinite(value[1]) && Math.abs(value[1]) <= 90;

function positions(value: unknown): LonLat[] | null {
  if (!Array.isArray(value)) return null;
  const out: LonLat[] = [];
  for (const p of value) {
    if (!isPosition(p)) return null;
    out.push([p[0], p[1]]);
  }
  return out;
}

function polygon(value: unknown): GeoPolygon | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rings: LonLat[][] = [];
  for (const ring of value) {
    const read = positions(ring);
    if (!read) return null;
    if (read.length >= 3) rings.push(read);
  }
  return rings.length > 0 ? { rings } : null;
}

interface Collected {
  polygons: GeoPolygon[];
  lines: LonLat[][];
  points: LonLat[];
}

function geometry(value: unknown, into: Collected, warnings: string[], where: string): void {
  if (typeof value !== 'object' || value === null) return;
  const g = value as { type?: unknown; coordinates?: unknown; geometries?: unknown };
  switch (g.type) {
    case 'Polygon': {
      const read = polygon(g.coordinates);
      if (read) into.polygons.push(read);
      else warnings.push(`${where}: a Polygon has invalid coordinates and was skipped`);
      return;
    }
    case 'MultiPolygon':
      if (!Array.isArray(g.coordinates)) return void warnings.push(`${where}: a MultiPolygon has no coordinate list`);
      for (const part of g.coordinates) {
        const read = polygon(part);
        if (read) into.polygons.push(read);
        else warnings.push(`${where}: part of a MultiPolygon has invalid coordinates and was skipped`);
      }
      return;
    case 'LineString': {
      const read = positions(g.coordinates);
      if (read && read.length >= 2) into.lines.push(read);
      else warnings.push(`${where}: a LineString has invalid coordinates and was skipped`);
      return;
    }
    case 'MultiLineString':
      if (!Array.isArray(g.coordinates)) return;
      for (const part of g.coordinates) {
        const read = positions(part);
        if (read && read.length >= 2) into.lines.push(read);
      }
      return;
    case 'Point':
      if (isPosition(g.coordinates)) into.points.push([g.coordinates[0], g.coordinates[1]]);
      else warnings.push(`${where}: a Point has invalid coordinates and was skipped`);
      return;
    case 'MultiPoint': {
      const read = positions(g.coordinates);
      if (read) into.points.push(...read);
      return;
    }
    case 'GeometryCollection':
      if (Array.isArray(g.geometries)) for (const part of g.geometries) geometry(part, into, warnings, where);
      return;
    default:
      warnings.push(`${where}: geometry type "${String(g.type)}" is not supported and was skipped`);
  }
}

/** The kind a feature is drawn as when the caller does not say: by geometry. */
function guessKind(collected: Collected, fallback: MapFeatureKind | 'auto'): MapFeatureKind {
  if (fallback !== 'auto') return fallback;
  if (collected.polygons.length > 0) return 'state';
  if (collected.lines.length > 0) return 'river';
  if (collected.points.length > 0) return 'city';
  return 'other';
}

/**
 * Reads GeoJSON (text or parsed) into named features. `nameProperty` picks the property that names a
 * feature (default: the first of name, NAME, GEN, NAME_1 ... that is present); unnamed features are
 * numbered. Throws with a clear message if the input is not GeoJSON at all.
 */
export function readGeoJson(input: unknown, options: { nameProperty?: string; kind?: MapFeatureKind | 'auto' } = {}): GeoReadResult {
  let data = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch {
      throw new Error('The GeoJSON is not valid JSON');
    }
  }
  if (typeof data !== 'object' || data === null || typeof (data as { type?: unknown }).type !== 'string') throw new Error('Not GeoJSON: expected an object with a "type" (FeatureCollection, Feature or a geometry)');
  const root = data as { type: string; features?: unknown };
  const rawFeatures: unknown[] =
    root.type === 'FeatureCollection' ? (Array.isArray(root.features) ? root.features : []) : root.type === 'Feature' ? [root] : [{ type: 'Feature', properties: {}, geometry: root }];
  const warnings: string[] = [];
  const features: GeoFeature[] = [];
  const used = new Map<string, number>();
  rawFeatures.forEach((raw, index) => {
    if (typeof raw !== 'object' || raw === null) return;
    const feature = raw as { properties?: unknown; geometry?: unknown };
    const properties = typeof feature.properties === 'object' && feature.properties !== null ? (feature.properties as Record<string, unknown>) : {};
    const collected: Collected = { polygons: [], lines: [], points: [] };
    const keys = options.nameProperty ? [options.nameProperty] : NAME_KEYS;
    const named = keys.map((key) => properties[key]).find((v) => (typeof v === 'string' && v.trim() !== '') || typeof v === 'number');
    let name = named === undefined ? `Feature ${index + 1}` : String(named).trim();
    geometry(feature.geometry, collected, warnings, `"${name}"`);
    if (collected.polygons.length + collected.lines.length + collected.points.length === 0) return;
    // Names are unique per import: a second "Bayern" becomes "Bayern 2".
    const seen = used.get(name) ?? 0;
    used.set(name, seen + 1);
    if (seen > 0) name = `${name} ${seen + 1}`;
    features.push({ name, kind: guessKind(collected, options.kind ?? 'auto'), polygons: collected.polygons, lines: collected.lines, points: collected.points, properties });
  });
  if (features.length === 0) warnings.push('The GeoJSON has no features with usable geometry');
  return { features, warnings };
}

/** Centre [lon, lat] of the bounding box of all coordinates of the features. */
export function featuresCenter(features: readonly GeoFeature[]): [number, number] {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  const add = (p: LonLat) => {
    minLon = Math.min(minLon, p[0]);
    maxLon = Math.max(maxLon, p[0]);
    minLat = Math.min(minLat, p[1]);
    maxLat = Math.max(maxLat, p[1]);
  };
  for (const f of features) {
    for (const poly of f.polygons) for (const ring of poly.rings) ring.forEach(add);
    for (const line of f.lines) line.forEach(add);
    f.points.forEach(add);
  }
  return Number.isFinite(minLon) ? [(minLon + maxLon) / 2, (minLat + maxLat) / 2] : [0, 0];
}
