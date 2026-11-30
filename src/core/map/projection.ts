// Geographic projection of map sets: longitude/latitude in degrees to scene coordinates on the ground plane.
//
// PROJECTION: local equirectangular (plate carrée scaled at the centre's latitude) around a centre point:
//   x =  R * (lon - lon0) * cos(lat0) / unitMeters      (east  = +X)
//   z = -R * (lat - lat0)             / unitMeters      (north = -Z, so the "top" view shows north up)
// with R = 6 371 008.8 m (mean earth radius). Distances are true along meridians everywhere and along the
// centre's parallel; for a region the size of a German state (~300 km) the east-west scale error at its
// edges stays below about 1 %, for Germany as a whole (~800 km north-south) about 6 % at the far edges.
// That is plenty for explainer maps; it is not meant for surveying.
export const EARTH_RADIUS = 6_371_008.8;
const RAD = Math.PI / 180;

export type LonLat = readonly [lon: number, lat: number];

export interface Projection {
  readonly center: LonLat;
  /** Real metres per scene unit. */
  readonly unitMeters: number;
}

/** Scene [x, z] of a longitude/latitude. */
export function project(p: Projection, lonLat: LonLat): [number, number] {
  const [lon0, lat0] = p.center;
  const k = EARTH_RADIUS / p.unitMeters;
  // `+ 0` turns -0 into 0.
  return [k * (lonLat[0] - lon0) * RAD * Math.cos(lat0 * RAD) + 0, -k * (lonLat[1] - lat0) * RAD + 0];
}

/** Longitude/latitude of a scene [x, z] (the inverse of `project`). */
export function unproject(p: Projection, xz: readonly [number, number]): [number, number] {
  const [lon0, lat0] = p.center;
  const k = EARTH_RADIUS / p.unitMeters;
  return [lon0 + xz[0] / (k * RAD * Math.cos(lat0 * RAD)), lat0 - xz[1] / (k * RAD)];
}

/** Great-circle distance in metres between two points (haversine), for checks. */
export function geoDistance(a: LonLat, b: LonLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Point on a globe of `radius` (scene units) centred at the origin: +Y is the north pole, lon 0 faces +Z. */
export function globePoint(lonLat: LonLat, radius: number): [number, number, number] {
  const lon = lonLat[0] * RAD;
  const lat = lonLat[1] * RAD;
  return [radius * Math.cos(lat) * Math.sin(lon), radius * Math.sin(lat), radius * Math.cos(lat) * Math.cos(lon)];
}
