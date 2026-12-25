// Values that earlier versions could save and the file schema refuses. They are repaired on the parsed JSON
// before validation, so that such files open again and the schema stays as it is. Only values of the right
// kind in the wrong range are touched; anything else is still rejected. (Meshes of compact files are repaired
// where they are decoded, core/fileFormat.ts.)
import { MAX_KEY_FRAME } from './animation';
import { base64ImageSize } from './imageInfo';
import { MAX_TEXTURE_SIZE, MISSING_TEXTURE_PNG, textureDataProblem, textureSizeProblem } from './materials';
import { MIN_SCALE } from './transformMath';
import { textureMimeTypes } from './types';
import type { Texture } from './types';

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
  image_sizes: number;
  image_types: number;
  /** Textures whose image was taken from a paint layer. */
  rebuilt_images: number;
  lost_layers: number;
  /** Names of the textures whose image became the placeholder. */
  placeholders: string[];
}

export const noRepairs = (): Repairs => ({ numbers: 0, instance_keys: 0, flipbooks: 0, texts: 0, image_sizes: 0, image_types: 0, rebuilt_images: 0, lost_layers: 0, placeholders: [] });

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

const fits = (size: { width: number; height: number }) => [size.width, size.height].every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_TEXTURE_SIZE);

/**
 * A texture earlier versions could save and the loader refuses: another size than its image has, another
 * type than it says, or an image that cannot be read. Paint layers of the texture's real size stay, and
 * one of them stands in for an image that is missing or no PNG. An image over the size limit of the data
 * stays refused.
 */
function repairImage(texture: Json, repairs: Repairs): void {
  const { data, width, height, name } = texture;
  const mimeType = texture.mimeType as Texture['mimeType'];
  if (typeof data !== 'string' || typeof width !== 'number' || typeof height !== 'number' || !textureMimeTypes.includes(mimeType)) return;
  const problem = textureDataProblem(mimeType, data);
  if (problem === 'tooLarge') return;
  const type = problem === null ? mimeType : problem === 'signature' ? textureMimeTypes.find((other) => !textureDataProblem(other, data)) : undefined;
  const header = type ? base64ImageSize(data) : null;
  // A header that cannot be read is let through by the loader, with a usable size.
  const readable = type !== undefined && fits(header ?? { width, height });

  // Layers are only touched when each has image data at all; anything else is rejected as before.
  const layers = Array.isArray(texture.layers) && texture.layers.every((l) => isRecord(l) && typeof l.data === 'string') ? (texture.layers as Json[]) : null;
  const layerSize = (layer: Json) => (textureDataProblem('image/png', layer.data as string) ? null : base64ImageSize(layer.data as string));
  const sized = (layers ?? []).flatMap((layer) => {
    const size = layerSize(layer);
    return size && fits(size) ? [{ layer, size }] : [];
  });
  const shown = readable ? (header && textureSizeProblem(data, width, height) ? header : { width, height }) : null;
  const matches = (size: { width: number; height: number }) => shown !== null && size.width === shown.width && size.height === shown.height;
  // Paint layers need a PNG: without one, the topmost visible layer is the image (matching its size, if there is one).
  const needsLayer = !readable || (type !== 'image/png' && sized.length > 0);
  const candidates = sized.some((s) => matches(s.size)) ? sized.filter((s) => matches(s.size)) : sized;
  const base = needsLayer ? (candidates.findLast((s) => s.layer.visible !== false) ?? candidates.at(-1)) : undefined;

  if (base) {
    Object.assign(texture, { mimeType: 'image/png', data: base.layer.data, ...base.size });
    repairs.rebuilt_images++;
  } else if (!readable) {
    Object.assign(texture, { mimeType: 'image/png', data: MISSING_TEXTURE_PNG, width: 16, height: 16 });
    delete texture.animation;
    repairs.placeholders.push(typeof name === 'string' ? name.slice(0, 60) : '');
  } else {
    if (type !== mimeType) {
      texture.mimeType = type;
      repairs.image_types++;
    }
    if (shown!.width !== width || shown!.height !== height) {
      Object.assign(texture, { width: shown!.width, height: shown!.height });
      repairs.image_sizes++;
    }
  }

  if (!layers) return;
  const kept = sized.filter((s) => texture.mimeType === 'image/png' && s.size.width === texture.width && s.size.height === texture.height).map((s) => s.layer);
  if (kept.length === layers.length && kept.length > 0) return;
  repairs.lost_layers += layers.length - kept.length;
  if (kept.length > 0) texture.layers = kept;
  else delete texture.layers;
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
    repairImage(texture, repairs);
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
