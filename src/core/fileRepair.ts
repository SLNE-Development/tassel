// Values that earlier versions could save and the file schema refuses. They are repaired on the parsed JSON
// before validation, so that such files open again and the schema stays as it is. Only values of the right
// kind in the wrong range are touched; anything else is still rejected. (Meshes of compact files are repaired
// where they are decoded, core/fileFormat.ts.)
import { MAX_KEY_FRAME } from './animation';
import { MIN_SCALE } from './transformMath';

/** Longest `by` text of a write-log entry the file schema takes. */
const MAX_WRITE_BY = 200;

/**
 * How much of a file was repaired in a way that loses something of it, for the notice about dropped data.
 * (A scale key of 0 becomes a scale that looks the same, so it is not counted.)
 */
export interface Repairs {
  numbers: number;
  instance_keys: number;
  flipbooks: number;
  texts: number;
}

export const noRepairs = (): Repairs => ({ numbers: 0, instance_keys: 0, flipbooks: 0, texts: 0 });

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const records = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const values = (value: unknown): Json[] => (isRecord(value) ? Object.values(value).filter(isRecord) : []);

/** NaN and infinity are written to JSON as null (compact files keep them as they are). */
const notFinite = (value: unknown) => value === null || (typeof value === 'number' && !Number.isFinite(value));

/** Replaces numbers that are not finite, in place (lists can be long, so they are not copied). */
function finiteList(list: unknown, fallback: number, repairs: Repairs): void {
  if (!Array.isArray(list)) return;
  for (let i = 0; i < list.length; i++) {
    if (!notFinite(list[i])) continue;
    list[i] = fallback;
    repairs.numbers++;
  }
}

function transform(value: unknown, repairs: Repairs): void {
  if (!isRecord(value)) return;
  finiteList(value.position, 0, repairs);
  finiteList(value.rotation, 0, repairs);
  finiteList(value.scale, 1, repairs);
}

/**
 * Keys beyond the last frame a file holds (never played: an animation is far shorter). The first of them
 * moves to that frame, because it still shapes what happens before it; the others are dropped.
 */
function limitFrames(keys: unknown, repairs: Repairs): unknown {
  if (!Array.isArray(keys)) return keys;
  const frameOf = (key: unknown) => (isRecord(key) && !notFinite(key.frame) ? (key.frame as number) : Infinity);
  // One pass: this runs before any size limit of the schema, so it has to stay linear.
  const kept: unknown[] = [];
  let first: Json | null = null;
  let atLast = false;
  for (const key of keys) {
    if (isRecord(key) && frameOf(key) > MAX_KEY_FRAME) {
      if (first === null || frameOf(key) < frameOf(first)) first = key;
      repairs.instance_keys++;
      continue;
    }
    atLast ||= frameOf(key) === MAX_KEY_FRAME;
    kept.push(key);
  }
  if (first === null) return keys;
  if (!atLast) kept.push({ ...first, frame: MAX_KEY_FRAME });
  return kept;
}

/** The values of the keys of a track. `zeroScale`: what a 0 in a scale key becomes (undefined = 0 is allowed). */
function keyValues(track: Json, repairs: Repairs, zeroScale?: number): void {
  for (const channel of ['position', 'rotation', 'scale']) {
    for (const key of records(track[channel])) {
      finiteList(key.value, channel === 'scale' ? 1 : 0, repairs);
      if (channel === 'scale' && zeroScale !== undefined && Array.isArray(key.value)) key.value = key.value.map((v) => (v === 0 ? zeroScale : v));
    }
  }
}

/** Repairs a parsed project file in place (compact meshes and instances already expanded). */
export function repairFileValues(raw: unknown, repairs: Repairs): void {
  if (!isRecord(raw)) return;
  for (const object of records(raw.objects)) {
    transform(object.transform, repairs);
    if (!isRecord(object.instances)) continue;
    for (const item of records(object.instances.items)) transform(item, repairs);
    // Only instance motions could be written beyond the last frame; object and camera keys never were.
    for (const track of values(object.instances.tracks)) {
      for (const channel of ['position', 'rotation', 'scale', 'visible']) if (track[channel] !== undefined) track[channel] = limitFrames(track[channel], repairs);
      keyValues(track, repairs);
    }
  }
  for (const texture of records(raw.textures)) {
    const { width, height, animation } = texture;
    // A flipbook is a strip of square frames; an image of another size is a still one.
    if (animation !== undefined && typeof width === 'number' && typeof height === 'number' && width > 0 && height % width !== 0) {
      delete texture.animation;
      repairs.flipbooks++;
    }
  }
  const animation = raw.animation;
  if (!isRecord(animation)) return;
  for (const track of values(animation.tracks)) keyValues(track, repairs, MIN_SCALE);
  for (const write of records(animation.writes)) {
    if (typeof write.by === 'string' && write.by.length > MAX_WRITE_BY) {
      write.by = write.by.slice(0, MAX_WRITE_BY);
      repairs.texts++;
    }
  }
}
