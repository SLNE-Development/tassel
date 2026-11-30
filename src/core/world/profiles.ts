// Cross sections of the road profiles (German road classes). All widths in meters.
import type { RoadProfileId } from './types';

export interface RoadProfile {
  readonly id: RoadProfileId;
  /** German display name. */
  readonly label: string;
  /** Paved width of the carriageway (both directions, including hard shoulders and median). */
  readonly width: number;
  readonly lanesPerDirection: number;
  readonly laneWidth: number;
  /** Width of the central reservation (motorway); 0 = none. */
  readonly median: number;
  /** Sidewalk width on each side; 0 = none. */
  readonly sidewalk: number;
  readonly centerLine: 'none' | 'dashed' | 'solid';
  /** Solid lines along the carriageway edges. */
  readonly edgeLines: boolean;
  /** Dashed lines between lanes of one direction. */
  readonly laneLines: boolean;
  /** Dead ends get a turning circle (Wendehammer). */
  readonly turningCircle: boolean;
  /** Zebra crossings at junctions with another road that has sidewalks. */
  readonly crossings: boolean;
  /** Surface material key (see generate.ts). */
  readonly surface: 'asphalt' | 'gravel' | 'paving' | 'ballast';
  /** Maximum grade of bridge ramps (rise per meter). */
  readonly maxGrade: number;
  /** Typical speed in m/s, used as the default by anim.follow_road. */
  readonly speed: number;
}

export const ROAD_PROFILES: Readonly<Record<RoadProfileId, RoadProfile>> = {
  anlieger: {
    id: 'anlieger', label: 'Anliegerstraße', width: 5.5, lanesPerDirection: 1, laneWidth: 2.75, median: 0, sidewalk: 2,
    centerLine: 'none', edgeLines: false, laneLines: false, turningCircle: true, crossings: true, surface: 'asphalt', maxGrade: 0.08, speed: 8.3,
  },
  sammel: {
    id: 'sammel', label: 'Sammelstraße', width: 7, lanesPerDirection: 1, laneWidth: 3.5, median: 0, sidewalk: 2.5,
    centerLine: 'dashed', edgeLines: false, laneLines: false, turningCircle: true, crossings: true, surface: 'asphalt', maxGrade: 0.07, speed: 13.9,
  },
  haupt: {
    id: 'haupt', label: 'Hauptstraße', width: 9, lanesPerDirection: 1, laneWidth: 4.5, median: 0, sidewalk: 3,
    centerLine: 'dashed', edgeLines: true, laneLines: false, turningCircle: true, crossings: true, surface: 'asphalt', maxGrade: 0.06, speed: 13.9,
  },
  bundes: {
    id: 'bundes', label: 'Bundesstraße', width: 8.5, lanesPerDirection: 1, laneWidth: 3.75, median: 0, sidewalk: 0,
    centerLine: 'dashed', edgeLines: true, laneLines: false, turningCircle: true, crossings: false, surface: 'asphalt', maxGrade: 0.05, speed: 27.8,
  },
  autobahn: {
    // 2 x (2 lanes of 3.75 + 3.0 hard shoulder + 0.5 inner strip) + 3.0 median.
    id: 'autobahn', label: 'Autobahn', width: 25, lanesPerDirection: 2, laneWidth: 3.75, median: 4, sidewalk: 0,
    centerLine: 'none', edgeLines: true, laneLines: true, turningCircle: false, crossings: false, surface: 'asphalt', maxGrade: 0.04, speed: 36.1,
  },
  feldweg: {
    id: 'feldweg', label: 'Feldweg', width: 3, lanesPerDirection: 1, laneWidth: 1.5, median: 0, sidewalk: 0,
    centerLine: 'none', edgeLines: false, laneLines: false, turningCircle: false, crossings: false, surface: 'gravel', maxGrade: 0.12, speed: 5.5,
  },
  fussweg: {
    id: 'fussweg', label: 'Fußweg', width: 2.5, lanesPerDirection: 1, laneWidth: 1.25, median: 0, sidewalk: 0,
    centerLine: 'none', edgeLines: false, laneLines: false, turningCircle: false, crossings: false, surface: 'paving', maxGrade: 0.1, speed: 1.4,
  },
  gleis: {
    id: 'gleis', label: 'Gleis', width: 3.2, lanesPerDirection: 1, laneWidth: 0, median: 0, sidewalk: 0,
    centerLine: 'none', edgeLines: false, laneLines: false, turningCircle: false, crossings: false, surface: 'ballast', maxGrade: 0.025, speed: 22,
  },
};

/** Width including sidewalks. */
export const outerWidth = (p: RoadProfile): number => p.width + 2 * p.sidewalk;

/**
 * Lateral offset (meters, positive = right of the direction of travel) of the centre of lane `lane`
 * (1 = the rightmost lane) of one direction. Rails run on the centre line.
 */
export function laneOffset(p: RoadProfile, lane: number): number {
  if (p.id === 'gleis') return 0;
  const n = p.lanesPerDirection;
  const l = Math.max(1, Math.min(n, Math.round(lane)));
  // Lanes are counted from the outside in: lane 1 is the outermost one.
  return p.median / 2 + (n - l + 0.5) * p.laneWidth;
}
