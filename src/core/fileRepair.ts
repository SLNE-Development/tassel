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

/**
 * Image data that is base64 but not in the padded form the schema takes (a `data:` prefix, white space, no padding,
 * the URL-safe alphabet), as the plain text, or null if it is no base64 at all.
 */
function normalisedBase64(data: string): string | null {
  const text = data.replace(/^\s*data:[^,]*,/i, '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (text.length === 0 || text.length % 4 === 1 || !/^[A-Za-z0-9+/]*$/.test(text)) return null;
  return text + '='.repeat((4 - (text.length % 4)) % 4);
}

const fits = (size: { width: number; height: number }) => [size.width, size.height].every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_TEXTURE_SIZE);

/**
 * A texture earlier versions could save and the loader refuses: another size than its image has, another
 * type than it says, or an image that cannot be read. Paint layers of the texture's real size stay, and
 * one of them stands in for an image that is missing or no PNG. An image over the size limit of the data
 * stays refused.
 */
function repairImage(texture: Json, repairs: Repairs): void {
  const { width, height, name } = texture;
  const mimeType = texture.mimeType as Texture['mimeType'];
  // A size of null is a NaN or infinity written to JSON: it is taken from the image header instead.
  const sizeOk = (n: unknown) => typeof n === 'number' || n === null;
  if (typeof texture.data !== 'string' || !sizeOk(width) || !sizeOk(height) || !textureMimeTypes.includes(mimeType)) return;
  let data = texture.data;
  let problem = textureDataProblem(mimeType, data);
  if (problem === 'tooLarge') return;
  if (problem === 'notBase64') {
    const fixed = normalisedBase64(data);
    if (fixed !== null) {
      data = fixed;
      problem = textureDataProblem(mimeType, data);
      texture.data = data;
    }
  }
  const type = problem === null ? mimeType : problem === 'signature' ? textureMimeTypes.find((other) => !textureDataProblem(other, data)) : undefined;
  const header = type ? base64ImageSize(data) : null;
  const declared = typeof width === 'number' && typeof height === 'number' ? { width, height } : null;
  // A header that cannot be read is let through by the loader, with a usable size.
  const readable = type !== undefined && fits(header ?? declared ?? { width: 0, height: 0 });

  // Layers are only touched when each has image data at all; anything else is rejected as before.
  const layers = Array.isArray(texture.layers) && texture.layers.every((l) => isRecord(l) && typeof l.data === 'string') ? (texture.layers as Json[]) : null;
  for (const layer of layers ?? []) {
    if (textureDataProblem('image/png', layer.data as string) !== 'notBase64') continue;
    const fixed = normalisedBase64(layer.data as string);
    if (fixed !== null) layer.data = fixed;
  }
  const layerSize = (layer: Json) => (textureDataProblem('image/png', layer.data as string) ? null : base64ImageSize(layer.data as string));
  const sized = (layers ?? []).flatMap((layer) => {
    const size = layerSize(layer);
    return size && fits(size) ? [{ layer, size }] : [];
  });
  // A PNG has no EXIF rotation: its header size is the size, swapped sides included. Photos may be shown rotated.
  let shown = !readable ? null : header && (!declared || type === 'image/png' || textureSizeProblem(data, declared.width, declared.height)) ? header : declared;
  const matches = (size: { width: number; height: number }) => shown !== null && size.width === shown.width && size.height === shown.height;
  // Layers are the one sign of what a PNG was meant to be: with sides swapped only, and layers of the declared size but none of the header's, they win.
  if (type === 'image/png' && header && declared && shown === header && header.width === declared.height && header.height === declared.width && !sized.some((s) => matches(s.size))) {
    const swapped = sized.filter((s) => s.size.width === declared.width && s.size.height === declared.height);
    if (swapped.length > 0) shown = declared;
  }
  const matching = sized.filter((s) => matches(s.size));
  // Paint layers need a PNG: a JPEG or WebP is replaced by a layer of its size, if there is one (else it stays and the
  // layers go). An unreadable image is replaced by the topmost visible layer, which is all of the picture that is left.
  const needsLayer = !readable || (type !== 'image/png' && matching.length > 0);
  const candidates = readable ? matching : sized;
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
  // The active animation and the other clips (`clips.others`) are written alike.
  repairAnimationValues(raw.animation, repairs);
  if (isRecord(raw.clips)) for (const clip of values(raw.clips.others)) repairAnimationValues(clip, repairs);
}

/** The values of one `animation` entry of a file: object tracks, the pose tracks of bones and the write log. */
function repairAnimationValues(animation: unknown, repairs: Repairs): void {
  if (!isRecord(animation)) return;
  for (const track of values(animation.tracks)) keyValues(track, repairs, MIN_SCALE);
  // A bone may be scaled to 0 (its pose is an offset), so a 0 stays.
  for (const armature of values(animation.bones)) for (const track of values(armature)) keyValues(track, repairs);
  for (const write of records(animation.writes)) {
    if (typeof write.by === 'string' && write.by.length > MAX_WRITE_BY) {
      write.by = write.by.slice(0, MAX_WRITE_BY);
      repairs.texts++;
    }
  }
}
