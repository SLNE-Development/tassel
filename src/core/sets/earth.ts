// The built-in "Erde" set: a low-poly globe in space, the last scale of a zoom chain (garden -> city ->
// state -> country -> earth). The continents are rough blobs placed at their real positions, recognisable
// from afar, not a geographic dataset. 1 unit = 100 km, so the globe has a radius of 63.71 units.
import { defaultRenderSettings, mergeRenderSettings } from '../render';
import { createPrimitive } from '../mesh/primitives';
import { emptyDocState } from '../state';
import type { DocState, Material, PolyMesh, SceneObject } from '../types';
import { EARTH_RADIUS, globePoint } from '../map/projection';
import { defaultSetSettings } from './schema';

export const EARTH_UNIT_METERS = 100_000;
export const EARTH_SET_PATH = 'builtin:erde';
const R = EARTH_RADIUS / EARTH_UNIT_METERS;

/** Continents as [lon, lat, angular radius in degrees]; several blobs per continent. */
const LAND: readonly (readonly [number, number, number])[] = [
  // Europe
  [10, 50, 9], [20, 55, 8], [0, 45, 6], [-4, 40, 5], [25, 62, 7], [14, 63, 6], [30, 48, 8], [12, 43, 3],
  // Africa
  [20, 5, 18], [15, 22, 14], [0, 15, 10], [30, -15, 12], [25, -27, 8], [40, 5, 8],
  // Asia
  [80, 50, 20], [100, 60, 18], [120, 45, 14], [75, 25, 10], [105, 25, 10], [45, 30, 10], [140, 60, 12], [135, 37, 4],
  // North America
  [-100, 45, 16], [-110, 58, 16], [-85, 35, 10], [-75, 50, 8], [-150, 63, 9], [-100, 22, 7],
  // Greenland
  [-42, 72, 9],
  // South America
  [-60, -10, 15], [-65, -30, 10], [-70, -45, 6], [-50, -5, 8],
  // Australia
  [134, -25, 13], [146, -38, 4],
  // Antarctica
  [0, -85, 14], [90, -80, 10], [-90, -80, 10], [180, -80, 10],
];

const RAD = Math.PI / 180;

function isLand(x: number, y: number, z: number): boolean {
  const len = Math.hypot(x, y, z);
  const lat = Math.asin(y / len) / RAD;
  const lon = Math.atan2(x, z) / RAD;
  for (const [blon, blat, radius] of LAND) {
    const d = Math.acos(Math.max(-1, Math.min(1, Math.sin(lat * RAD) * Math.sin(blat * RAD) + Math.cos(lat * RAD) * Math.cos(blat * RAD) * Math.cos((lon - blon) * RAD)))) / RAD;
    // A little wobble so the coasts are not perfect circles.
    const wobble = 1 + 0.18 * Math.sin(lon * 0.37 + lat * 0.21) * Math.cos(lat * 0.29 - lon * 0.13);
    if (d < radius * wobble) return true;
  }
  return false;
}

/** The land faces of a finely subdivided icosahedron, lifted slightly above the ocean. */
function landMesh(): PolyMesh {
  const sphere = createPrimitive('ico_sphere', { radius: R * 1.006, subdivisions: 4 });
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const faces: number[][] = [];
  for (const face of sphere.faces) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const v of face) {
      cx += sphere.positions[v * 3];
      cy += sphere.positions[v * 3 + 1];
      cz += sphere.positions[v * 3 + 2];
    }
    if (!isLand(cx, cy, cz)) continue;
    faces.push(
      face.map((v) => {
        let index = remap.get(v);
        if (index === undefined) {
          index = positions.length / 3;
          remap.set(v, index);
          positions.push(sphere.positions[v * 3], sphere.positions[v * 3 + 1], sphere.positions[v * 3 + 2]);
        }
        return index;
      }),
    );
  }
  return { positions, faces };
}

const material = (id: string, name: string, baseColor: string, roughness = 0.85): Material => ({ id, name, baseColor, metallic: 0, roughness, emissive: '#000000', emissiveStrength: 0, normalScale: 1, maps: {} });

const object = (id: string, name: string, mesh: PolyMesh, materialId: string, smooth: boolean): SceneObject => ({
  id,
  name,
  visible: true,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  mesh,
  modifiers: [],
  smooth,
  groupId: null,
  materialId,
});

/** The "Erde" set as a document state. */
export function earthSetState(): DocState {
  const ocean = object('ocean', 'Ozean', createPrimitive('ico_sphere', { radius: R, subdivisions: 4 }), 'ocean', true);
  const land = object('land', 'Kontinente', landMesh(), 'land', false);
  const up = (lon: number, lat: number) => globePoint([lon, lat], 1);
  return {
    ...emptyDocState,
    format: 'set',
    objects: { ocean, land },
    order: ['ocean', 'land'],
    materials: { ocean: material('ocean', 'Ozean', '#1f5fa8', 0.35), land: material('land', 'Land', '#5f9a4a') },
    render: mergeRenderSettings(defaultRenderSettings, {
      environment: { preset: 'night', intensity: 0.4 },
      sun: { enabled: true, azimuth: 30, elevation: 20, intensity: 5 },
      background: { type: 'color', color: '#02040a' },
      ground: { type: 'none' },
    }),
    set: {
      ...defaultSetSettings,
      unitMeters: EARTH_UNIT_METERS,
      anchors: [
        { name: 'Deutschland', position: globePoint([10.4, 51.2], R * 1.006), up: up(10.4, 51.2) },
        { name: 'NRW', position: globePoint([7.6, 51.5], R * 1.006), up: up(7.6, 51.5) },
        { name: 'Nordpol', position: [0, R * 1.006, 0], up: [0, 1, 0] },
      ],
      cameras: [{ name: 'All', position: globePoint([10, 35], R * 3.2), target: [0, 0, 0], fov: 40 }],
    },
  };
}
