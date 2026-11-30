// The extra outputs of render.video next to the pictures: tracked screen positions, the frames of the
// depth and object-id sequences and the files that explain them. DOM-free.
import { objectWorldBounds } from './bounds';
import { resolveObjectId } from './refs';
import { anchorPoint, idColor, projectPoint, toHex, type ScreenPoint, type TrackAnchor, type TrackCamera, type TrackPoint } from './tracking';
import type { DocState, Vec3 } from './types';

/** A tracked point with its object resolved to an id. */
export interface ResolvedTrackPoint {
  name: string;
  position?: Vec3;
  objectId?: string;
  anchor: TrackAnchor;
  offset: Vec3;
}

/** Checks names and resolves object references once, before the first frame. Throws a clear message. */
export function resolveTrack(state: DocState, points: readonly TrackPoint[]): ResolvedTrackPoint[] {
  const names = new Set<string>();
  return points.map((p) => {
    if (names.has(p.name)) throw new Error(`Two tracked points are called "${p.name}": give every point its own name`);
    names.add(p.name);
    const resolved: ResolvedTrackPoint = { name: p.name, anchor: p.anchor ?? 'center', offset: p.offset ?? [0, 0, 0] };
    if (p.objectId !== undefined) resolved.objectId = resolveObjectId(state, p.objectId);
    else resolved.position = p.position;
    return resolved;
  });
}

/** One tracked point in one frame; `null` where the object has no geometry or is gone at that frame. */
export type TrackedPoint = (ScreenPoint & { world: Vec3; objectVisible?: boolean }) | null;

/** Where every tracked point is in the picture of one frame. `state` is the document at that frame. */
export function trackFrame(state: DocState, points: readonly ResolvedTrackPoint[], camera: TrackCamera, width: number, height: number): Record<string, TrackedPoint> {
  const out: Record<string, TrackedPoint> = {};
  for (const p of points) {
    let world: Vec3 | null = p.position ?? null;
    let objectVisible: boolean | undefined;
    if (p.objectId !== undefined) {
      const obj = state.objects[p.objectId];
      if (!obj) {
        out[p.name] = null;
        continue;
      }
      objectVisible = obj.visible;
      world = anchorPoint(p.anchor, objectWorldBounds(state, p.objectId), obj.transform.position);
    }
    const at: Vec3 = [world![0] + p.offset[0], world![1] + p.offset[1], world![2] + p.offset[2]];
    const screen = projectPoint(at, camera, width, height);
    const round = (n: number) => Math.round(n * 1e4) / 1e4;
    out[p.name] = { ...screen, visible: screen.visible && objectVisible !== false, world: [round(at[0]), round(at[1]), round(at[2])], ...(objectVisible !== undefined ? { objectVisible } : {}) };
  }
  return out;
}

/** File name of a frame of an image sequence: frame_000042.png (the animation frame number). */
export function frameFileName(frame: number): string {
  return `frame_${String(frame).padStart(6, '0')}.png`;
}

/** Joins a folder and a file name with the folder's own separator. */
export function joinPath(folder: string, name: string): string {
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return /[\\/]$/.test(folder) ? `${folder}${name}` : `${folder}${separator}${name}`;
}

/** What the colours of the id mask stand for: colour -> object, for the objects that are drawn. */
export function idLegend(state: DocState, order: readonly string[]): Record<string, { id: string; name: string }> {
  const legend: Record<string, { id: string; name: string }> = {};
  order.forEach((id, index) => {
    const obj = state.objects[id];
    if (obj) legend[toHex(idColor(index))] = { id, name: obj.name };
  });
  return legend;
}

/** UTF-8 text as base64, for writing the JSON files through the output-file service. */
export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
