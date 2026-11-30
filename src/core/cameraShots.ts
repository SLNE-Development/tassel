// The camera as a shot list (camera.shots_set): every shot is a stretch of frames with a start pose and a
// simple move; the shots become camera keys with hard cuts between them. Also the checks of a shot: camera
// inside an object, subject hidden behind something. DOM-free, pure.
import { DEFAULT_CAMERA_FOV, animatedState, cameraAt, ease } from './animation';
import { objectWorldBounds } from './bounds';
import { raycast } from './raycast';
import { quaternionMatrix, apply3, roundVec3 } from './transformMath';
import type { Animation, CameraKey, CameraShot, DocState, ShotMove, Vec3 } from './types';

/** Angular moves (pan, orbit) get a key at least every this many degrees. */
const SHOT_ANGLE_STEP = 2;

export const SHOT_HINT =
  "Moves: 'static' = the camera stands still; 'push' = it travels straight towards the target by `amount` meters (default: 30 % of the distance; negative = pull back); " +
  "'pan' = it stays where it is and turns about the vertical axis by `amount` degrees (default 30; positive = to the left, counter-clockwise seen from above), the target swinging round; " +
  "'crane' = it rises by `amount` meters (default: a quarter of the distance, at least 1 m; negative = down) while looking at the target; " +
  "'orbit' = it circles the target about the vertical axis by `amount` degrees (default 45, counter-clockwise seen from above) at constant distance and height. " +
  "`ease`: 'smooth' (default) eases in and out over the shot, 'linear' moves at constant speed.";

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const length3 = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

function yaw(degrees: number) {
  const h = (degrees * Math.PI) / 360;
  return quaternionMatrix(0, Math.sin(h), 0, Math.cos(h));
}

/** The default `amount` of a move for a camera `distance` meters from its target. */
export function defaultAmount(move: ShotMove, distance: number): number {
  switch (move) {
    case 'push':
      return distance * 0.3;
    case 'pan':
      return 30;
    case 'crane':
      return Math.max(1, distance / 4);
    case 'orbit':
      return 45;
    default:
      return 0;
  }
}

/** Camera pose of a shot at progress `s` (0..1, already eased). */
export function shotPose(shot: CameraShot, s: number): { position: Vec3; target: Vec3 } {
  const { position, target } = shot;
  const distance = length3(sub(target, position));
  const amount = shot.amount ?? defaultAmount(shot.move, distance);
  switch (shot.move) {
    case 'push': {
      // Never closer than 5 % of the distance (nor through the target).
      const travel = Math.min(amount, distance * 0.95) * s;
      const dir = scale3(sub(target, position), 1 / (distance || 1));
      return { position: roundVec3(add(position, scale3(dir, travel))), target };
    }
    case 'crane':
      return { position: roundVec3([position[0], position[1] + amount * s, position[2]]), target };
    case 'pan':
      return { position, target: roundVec3(add(position, apply3(yaw(amount * s), sub(target, position)))) };
    case 'orbit':
      return { position: roundVec3(add(target, apply3(yaw(amount * s), sub(position, target)))), target };
    default:
      return { position, target };
  }
}

/**
 * The camera keys of one shot: on its first frame and its last frame (`to - 1`), angular moves also in
 * between (at least every 2 degrees). The last key is a 'step' key, so the camera holds there and cuts to
 * whatever comes next.
 */
export function shotKeys(shot: CameraShot): CameraKey[] {
  const last = shot.to - 1;
  const key = (frame: number, s: number, interpolation: CameraKey['interpolation']): CameraKey => ({ frame, ...shotPose(shot, s), fov: shot.fov, interpolation });
  const distance = length3(sub(shot.target, shot.position));
  const amount = shot.amount ?? defaultAmount(shot.move, distance);
  if (shot.move === 'static' || amount === 0 || last === shot.from) return [key(shot.from, 0, 'step')];
  if (shot.move === 'push' || shot.move === 'crane') return [key(shot.from, 0, shot.ease), key(last, 1, 'step')];
  // pan / orbit: a circle, baked into linear keys.
  const span = last - shot.from;
  const segments = Math.min(span, Math.max(1, Math.ceil(Math.abs(amount) / SHOT_ANGLE_STEP)));
  const frames = new Set<number>();
  for (let i = 0; i <= segments; i++) frames.add(shot.from + Math.round((i * span) / segments));
  const list = [...frames].sort((a, b) => a - b);
  return list.map((frame, i) => key(frame, ease(shot.ease, (frame - shot.from) / span), i < list.length - 1 ? 'linear' : 'step'));
}

/** Checks a shot list: names, ranges, order. Returns the shots sorted by start; throws on overlaps. */
export function validateShots(shots: readonly CameraShot[]): CameraShot[] {
  const sorted = [...shots].sort((a, b) => a.from - b.from);
  sorted.forEach((shot, i) => {
    if (shot.to <= shot.from) throw new Error(`Shot "${shot.name}": the end (frame ${shot.to}) must come after the start (frame ${shot.from})`);
    if (shot.position.every((v, a) => v === shot.target[a])) throw new Error(`Shot "${shot.name}": position and target must differ`);
    const next = sorted[i + 1];
    if (next && next.from < shot.to) {
      throw new Error(`Shots "${shot.name}" (frames ${shot.from}..${shot.to - 1}) and "${next.name}" (from frame ${next.from}) overlap; a shot must end at or before the start of the next one`);
    }
  });
  return sorted;
}

/** The camera keys of a whole shot list (validated and sorted). */
export function shotListKeys(shots: readonly CameraShot[]): CameraKey[] {
  return validateShots(shots).flatMap(shotKeys);
}

/**
 * Whether the camera keys still are what the shot list makes of them in its frame range (they may have
 * been edited by hand since).
 */
export function shotsInSync(animation: Animation | undefined): boolean {
  const shots = animation?.shots;
  if (!animation || !shots || shots.length === 0) return true;
  let keys: CameraKey[];
  try {
    keys = shotListKeys(shots);
  } catch {
    return false;
  }
  const from = shots[0].from;
  const to = shots[shots.length - 1].to - 1;
  const actual = animation.camera.filter((k) => k.frame >= from && k.frame <= to);
  return JSON.stringify(actual) === JSON.stringify(keys);
}

/** The shot that shows `frame`, or null. */
export function shotAt(shots: readonly CameraShot[] | undefined, frame: number): CameraShot | null {
  return shots?.find((s) => frame >= s.from && frame < s.to) ?? null;
}

export interface ShotWarning {
  shot: string;
  frame: number;
  kind: 'camera_inside' | 'target_occluded';
  objectId: string;
  objectName: string;
  message: string;
}

const AXES: Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * Problems of a shot, checked on its first, middle and last frame with the scene as animated there:
 * the camera inside an object (most rays from it leave that object through its back faces), and the
 * target hidden behind another object (the line of sight hits something before the object the target is in).
 */
export function shotWarnings(state: DocState, shot: CameraShot): ShotWarning[] {
  const warnings: ShotWarning[] = [];
  const last = shot.to - 1;
  const frames = [...new Set([shot.from, Math.round((shot.from + last) / 2), last])];
  const reported = new Set<string>();
  const animation = { ...(state.animation ?? { fps: 24, frameCount: 1, tracks: {}, camera: [] }), camera: shotKeys(shot) };
  for (const frame of frames) {
    const camera = cameraAt(animation, frame);
    if (!camera) continue;
    const scene = animatedState(state, frame);
    const ids = scene.order.filter((id) => scene.objects[id].visible);
    if (ids.length === 0) break;
    // Inside: of six rays along the axes, at least four leave the same object through a back face.
    const backHits = new Map<string, number>();
    for (const dir of AXES) {
      const hit = raycast(scene, ids, camera.position, dir);
      if (hit && !hit.frontFacing) backHits.set(hit.objectId, (backHits.get(hit.objectId) ?? 0) + 1);
    }
    const inside = [...backHits].filter(([, n]) => n >= 4).map(([id]) => id);
    for (const id of inside) {
      const key = `inside\u0000${id}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const name = scene.objects[id].name;
      warnings.push({ shot: shot.name, frame, kind: 'camera_inside', objectId: id, objectName: name, message: `Shot "${shot.name}", frame ${frame}: the camera is inside "${name}".` });
    }
    // Occluded: the line of sight to the target, ignoring objects the target lies in and objects the camera is in.
    const toTarget = sub(camera.target, camera.position);
    const distance = length3(toTarget);
    if (distance < 1e-6) continue;
    const holders = new Set(
      ids.filter((id) => {
        const b = objectWorldBounds(scene, id);
        return b !== null && camera.target.every((v, a) => v >= b.min[a] - 1e-6 && v <= b.max[a] + 1e-6);
      }),
    );
    const others = ids.filter((id) => !holders.has(id) && !inside.includes(id));
    const hit = raycast(scene, others, camera.position, scale3(toTarget, 1 / distance), distance * 0.999);
    if (hit) {
      const key = `occluded\u0000${hit.objectId}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const name = scene.objects[hit.objectId].name;
      warnings.push({
        shot: shot.name,
        frame,
        kind: 'target_occluded',
        objectId: hit.objectId,
        objectName: name,
        message: `Shot "${shot.name}", frame ${frame}: the target is hidden behind "${name}" (${Math.round(hit.distance * 100) / 100} m from the camera, the target is ${Math.round(distance * 100) / 100} m away).`,
      });
    }
  }
  return warnings;
}

/** A shot with defaults filled in. */
export function makeShot(input: Partial<CameraShot> & Pick<CameraShot, 'name' | 'from' | 'to' | 'position' | 'target'>): CameraShot {
  return {
    name: input.name,
    from: input.from,
    to: input.to,
    position: input.position,
    target: input.target,
    fov: input.fov ?? DEFAULT_CAMERA_FOV,
    move: input.move ?? 'static',
    ease: input.ease ?? 'smooth',
    ...(input.amount !== undefined ? { amount: input.amount } : {}),
  };
}
