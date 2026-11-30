// Zoom chains: one camera move out through several scales (garden -> city -> state -> country -> earth), each
// scale a set of its own.
//
// HOW IT WORKS: the camera's altitude above the current anchor, in REAL metres, grows exponentially (constant
// zoom speed on screen, eased at both ends) from `startAltitude` to `endAltitude`. Each step owns the
// altitudes up to its `until`; while the altitude is in a step's range, that step's set is shown (a set shot)
// and the camera stands above that set's anchor, at altitude / unitMeters in set units. The output is one
// camera key per frame plus one set shot per step.
//
// LIMITATION: the switch from one set to the next is a hard cut at matching scale (the anchor stays in the
// centre of the picture and the visible ground has the same real size before and after), not a blend of two
// scenes: if the two sets look alike around the anchor at that altitude (the city's surroundings drawn in the
// map's style, the map's surroundings matching the globe), the cut is hard to see; true continuity would need
// both sets rendered at once with a cross-fade, which the renderers do not do.
import { describeBounds, worldBounds } from '../bounds';
import { DEFAULT_CAMERA_FOV } from '../animation';
import type { CameraKey, DocState, Vec3 } from '../types';
import { regionCentroid } from '../map/build';
import type { SetShot, ZoomChain } from './types';

/** What the planner needs to know about one step's set. */
export interface ZoomStepInfo {
  readonly path: string;
  /** Real metres per set unit. */
  readonly unitMeters: number;
  readonly anchor: Vec3;
  /** Direction the camera backs away along (unit vector). */
  readonly up: Vec3;
  /** Real size of the set in metres (half its larger horizontal extent). */
  readonly extentMeters: number;
}

export interface ZoomPlan {
  readonly keys: CameraKey[];
  readonly shots: Omit<SetShot, 'id'>[];
  /** Where the chain cuts from one set to the next. */
  readonly switches: { frame: number; from: string; to: string; altitude: number }[];
  /** Altitude in metres at which each step is left (the last one: the end altitude). */
  readonly altitudes: number[];
}

const normalize = (v: Vec3): Vec3 => {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
};

/** Smooth start and stop (cubic ease in-out). */
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** A direction perpendicular to `up` to tilt the camera towards: south (+Z), or +X when up is along Z. */
function backOf(up: Vec3): Vec3 {
  const z: Vec3 = [0, 0, 1];
  const d = up[2];
  const v: Vec3 = [z[0] - d * up[0], z[1] - d * up[1], z[2] - d * up[2]];
  return Math.hypot(v[0], v[1], v[2]) < 1e-6 ? [1, 0, 0] : normalize(v);
}

/** The default altitude at which a step is left: a bit more than the set's own size. */
export const defaultUntil = (info: Pick<ZoomStepInfo, 'extentMeters'>) => info.extentMeters * 1.2;

/** Camera keys and set shots of a chain. Throws with a clear message when the altitudes do not grow. */
export function planZoomChain(chain: Omit<ZoomChain, 'shotIds'>, fps: number, infos: readonly ZoomStepInfo[]): ZoomPlan {
  if (infos.length === 0) throw new Error('A zoom chain needs at least one step');
  const altitudes: number[] = [];
  let previous = chain.startAltitude;
  infos.forEach((info, i) => {
    const last = i === infos.length - 1;
    const given = last ? chain.endAltitude : chain.steps[i]?.until;
    // A default never makes the chain stall: each step takes at least a doubling of the altitude.
    const until = given ?? Math.max(last ? info.extentMeters * 2.5 : defaultUntil(info), previous * 2);
    if (!(until > previous)) {
      throw new Error(
        `Zoom chain step ${i + 1} ("${info.path}") would end at an altitude of ${Math.round(until)} m, which is not above where it starts (${Math.round(previous)} m). Give the steps growing "until" altitudes (or a larger endAltitude), ordered from small to large scale.`,
      );
    }
    altitudes.push(until);
    previous = until;
  });
  const frames = Math.max(1, Math.round(chain.duration * fps));
  const h0 = Math.log(chain.startAltitude);
  const h1 = Math.log(altitudes[altitudes.length - 1]);
  const tilt = (chain.tilt * Math.PI) / 180;
  const keys: CameraKey[] = [];
  const stepOfFrame: number[] = [];
  for (let k = 0; k <= frames; k++) {
    const altitude = Math.exp(h0 + (h1 - h0) * easeInOut(k / frames));
    let step = altitudes.findIndex((until) => altitude < until);
    if (step < 0) step = infos.length - 1;
    stepOfFrame.push(step);
    const info = infos[step];
    const up = normalize(info.up);
    const back = backOf(up);
    const dir = normalize([up[0] * Math.cos(tilt) + back[0] * Math.sin(tilt), up[1] * Math.cos(tilt) + back[1] * Math.sin(tilt), up[2] * Math.cos(tilt) + back[2] * Math.sin(tilt)]);
    const d = altitude / info.unitMeters;
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    keys.push({
      frame: chain.from + k,
      position: [round(info.anchor[0] + dir[0] * d), round(info.anchor[1] + dir[1] * d), round(info.anchor[2] + dir[2] * d)],
      target: [round(info.anchor[0]), round(info.anchor[1]), round(info.anchor[2])],
      fov: DEFAULT_CAMERA_FOV,
      interpolation: 'linear',
    });
  }
  // Keys right before a cut hold their value (the next key is in another set's coordinates).
  for (let k = 0; k < frames; k++) if (stepOfFrame[k] !== stepOfFrame[k + 1]) keys[k] = { ...keys[k], interpolation: 'step' };
  const shots: Omit<SetShot, 'id'>[] = [];
  const switches: ZoomPlan['switches'] = [];
  let start = 0;
  for (let k = 1; k <= frames + 1; k++) {
    if (k <= frames && stepOfFrame[k] === stepOfFrame[start]) continue;
    const step = stepOfFrame[start];
    shots.push({ from: chain.from + start, to: chain.from + k - 1, path: infos[step].path, params: {}, transition: 'cut' });
    if (k <= frames) switches.push({ frame: chain.from + k, from: infos[step].path, to: infos[stepOfFrame[k]].path, altitude: Math.round(altitudes[step]) });
    start = k;
  }
  return { keys, shots, switches, altitudes };
}

/**
 * Where a zoom chain step stands in a set: the named anchor, else a map region's centre, a camera's target or
 * an object of that name (case-insensitive), else the middle of the set's top. Null if `name` is given and
 * nothing has that name.
 */
export function resolveAnchor(set: DocState, name: string | undefined): { position: Vec3; up: Vec3 } | null {
  const settings = set.set;
  const bounds = worldBounds(set, set.order);
  const box = bounds ? describeBounds(bounds) : null;
  if (!name) return { position: box ? [box.center[0], bounds!.max[1], box.center[2]] : [0, 0, 0], up: [0, 1, 0] };
  const key = name.trim().toLowerCase();
  const anchor = settings?.anchors.find((a) => a.name.toLowerCase() === key);
  if (anchor) return { position: anchor.position, up: anchor.up ?? [0, 1, 0] };
  const region = settings?.map ? Object.values(settings.map.regions).find((r) => r.name.toLowerCase() === key) : undefined;
  if (region) {
    const [x, z] = regionCentroid(region.rings);
    const top = set.objects[region.objectId] ? (worldBounds(set, [region.objectId])?.max[1] ?? 0) : 0;
    return { position: [x, top, z], up: [0, 1, 0] };
  }
  const camera = settings?.cameras.find((c) => c.name.toLowerCase() === key);
  if (camera) return { position: camera.target, up: [0, 1, 0] };
  const id = set.order.find((i) => set.objects[i]?.name.toLowerCase() === key);
  if (id) {
    const b = worldBounds(set, [id]);
    const p = set.objects[id].transform.position;
    return { position: b ? [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2] : p, up: [0, 1, 0] };
  }
  return null;
}

/** Half the larger horizontal side of the set's content, in real metres (at least 1 m). */
export function setExtentMeters(set: DocState): number {
  const bounds = worldBounds(set, set.order);
  const unit = set.set?.unitMeters ?? 1;
  if (!bounds) return unit;
  const size = Math.max(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2], bounds.max[1] - bounds.min[1]);
  return Math.max(1, (size / 2) * unit);
}
