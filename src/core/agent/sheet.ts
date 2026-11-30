// Contact sheets and survey cameras for agents (view.screenshot extensions, view.survey): the pure part.
// No DOM: the pixels are drawn by `AgentToolsService.composeSheet`.
import type { Bounds } from '../bounds';
import { cameraBasis, fitDistance, SHEET_GAP } from '../screenshotViews';
import type { ScreenshotCamera, Vec3 } from '../types';
import type { PixelRect } from './service';

/** Most tiles one contact sheet holds (6 x 6). */
export const MAX_CONTACT_TILES = 36;
/** A tile smaller than this shows nothing useful. */
export const MIN_CONTACT_TILE = 48;

export interface ContactTile {
  /** The whole tile, caption included. */
  tile: PixelRect;
  /** Where the rendered picture goes, below the caption. */
  image: PixelRect;
}

export interface ContactSheet {
  width: number;
  height: number;
  columns: number;
  rows: number;
  labelHeight: number;
  fontSize: number;
  tiles: ContactTile[];
}

const fontFor = (imageHeight: number) => Math.max(11, Math.min(16, Math.round(imageHeight * 0.05)));

/** Columns for `count` tiles: as square a grid as possible, or what the caller asks for. */
export function sheetColumns(count: number, columns?: number): number {
  if (columns !== undefined) return Math.max(1, Math.min(count, Math.floor(columns)));
  return Math.max(1, Math.ceil(Math.sqrt(count)));
}

function checkCount(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CONTACT_TILES) throw new Error(`A contact sheet holds 1 to ${MAX_CONTACT_TILES} pictures, not ${count}`);
}

/**
 * `count` tiles on a sheet of exactly `width` x `height` pixels, filled row by row, separated by a thin
 * line, each with a caption strip on top. Throws if a picture would be smaller than MIN_CONTACT_TILE.
 */
export function fitContactSheet(count: number, width: number, height: number, columns?: number): ContactSheet {
  checkCount(count);
  const cols = sheetColumns(count, columns);
  const rows = Math.ceil(count / cols);
  const edge = (i: number, n: number, size: number) => Math.round((i * (size + SHEET_GAP)) / n);
  const cell = (i: number, n: number, size: number) => ({ start: edge(i, n, size), size: edge(i + 1, n, size) - SHEET_GAP - edge(i, n, size) });
  const rowHeight = cell(0, rows, height).size;
  const fontSize = fontFor(rowHeight);
  const labelHeight = fontSize + 8;
  const tiles: ContactTile[] = [];
  for (let i = 0; i < count; i++) {
    const h = cell(i % cols, cols, width);
    const v = cell(Math.floor(i / cols), rows, height);
    const tile = { x: h.start, y: v.start, width: h.size, height: v.size };
    const image = { x: tile.x, y: tile.y + labelHeight, width: tile.width, height: tile.height - labelHeight };
    if (image.width < MIN_CONTACT_TILE || image.height < MIN_CONTACT_TILE) {
      throw new Error(`${count} pictures do not fit on a ${width} x ${height} sheet (each would be ${Math.max(0, image.width)} x ${Math.max(0, image.height)} pixels). Use a larger width/height or fewer pictures.`);
    }
    tiles.push({ tile, image });
  }
  return { width, height, columns: cols, rows, labelHeight, fontSize, tiles };
}

/** `count` tiles whose pictures are each `tileWidth` x `tileHeight`; the sheet grows to hold them. */
export function gridContactSheet(count: number, tileWidth: number, tileHeight: number, columns?: number): ContactSheet {
  checkCount(count);
  const cols = sheetColumns(count, columns);
  const rows = Math.ceil(count / cols);
  const fontSize = fontFor(tileHeight);
  const labelHeight = fontSize + 8;
  const cellHeight = tileHeight + labelHeight;
  const tiles: ContactTile[] = [];
  for (let i = 0; i < count; i++) {
    const x = (i % cols) * (tileWidth + SHEET_GAP);
    const y = Math.floor(i / cols) * (cellHeight + SHEET_GAP);
    tiles.push({ tile: { x, y, width: tileWidth, height: cellHeight }, image: { x, y: y + labelHeight, width: tileWidth, height: tileHeight } });
  }
  return { width: cols * tileWidth + (cols - 1) * SHEET_GAP, height: rows * cellHeight + (rows - 1) * SHEET_GAP, columns: cols, rows, labelHeight, fontSize, tiles };
}

/** Splits `items` into chunks of at most `size` (one contact sheet each). */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const DEFAULT_FOV = 40;

/**
 * Where a world point appears in a picture taken with `camera` (a perspective camera, vertical fov) drawn into
 * `rect`: pixel coordinates of the sheet, or null when the point is behind the camera or outside the picture.
 */
export function projectToRect(point: Vec3, camera: ScreenshotCamera, rect: PixelRect): { x: number; y: number; depth: number } | null {
  const { back, right, up } = cameraBasis(camera.position, camera.target);
  const d: Vec3 = [point[0] - camera.position[0], point[1] - camera.position[1], point[2] - camera.position[2]];
  const depth = -(d[0] * back[0] + d[1] * back[1] + d[2] * back[2]);
  if (depth <= 1e-6) return null;
  const tanV = Math.tan(((camera.fov ?? DEFAULT_FOV) * Math.PI) / 360);
  const tanH = tanV * (rect.width / rect.height);
  const sx = (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / (depth * tanH);
  const sy = (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / (depth * tanV);
  if (Math.abs(sx) > 1 || Math.abs(sy) > 1) return null;
  return { x: rect.x + ((sx + 1) / 2) * rect.width, y: rect.y + ((1 - sy) / 2) * rect.height, depth };
}

const corners = (b: Bounds): Vec3[] => {
  const out: Vec3[] = [];
  for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) out.push([x, y, z]);
  return out;
};

const round = (v: number) => Math.round(v * 1000) / 1000;
const round3 = (v: readonly number[]): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

/**
 * A camera that shows the box from `direction` (from the box towards the camera; default from the front right,
 * a little from above), with the box filling the frame of the given aspect ratio.
 */
export function cameraForBounds(b: Bounds, direction: Vec3 = [1, 0.7, 1], fov = DEFAULT_FOV, aspect = 4 / 3): ScreenshotCamera {
  const center: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  const dir: Vec3 = [direction[0] / length, direction[1] / length, direction[2] / length];
  // Some room around small things, so a finding shows its surroundings.
  const padded: Bounds = { min: b.min.map((v) => v - 1) as Vec3, max: b.max.map((v) => v + 1) as Vec3 };
  const distance = fitDistance(corners(padded), center, dir, fov, aspect);
  return { position: round3(center.map((v, i) => v + dir[i] * distance)), target: round3(center), fov };
}

/** The ground area a survey covers, on X/Z. */
export interface SurveyArea {
  min: readonly [number, number];
  max: readonly [number, number];
}

export interface SurveyShot {
  label: string;
  camera: ScreenshotCamera;
  /** Ground cell (aerial shots) or group (group shots). */
  cell?: { column: number; row: number; center: [number, number] };
  groupId?: string;
}

/**
 * The aerial grid of a survey: one camera per `cell` x `cell` square of the area, `height` meters above
 * `groundY`, looking north (toward -Z) at `angle` degrees below the horizon (90 = straight down), with a
 * field of view that shows the whole cell. Cells are named by column letter and row number ("B3").
 */
export function aerialShots(area: SurveyArea, cell: number, height: number, angle: number, groundY = 0, aspect = 4 / 3): SurveyShot[] {
  if (!(cell > 0)) throw new Error('cell must be greater than 0');
  const columns = Math.max(1, Math.ceil((area.max[0] - area.min[0]) / cell - 1e-9));
  const rows = Math.max(1, Math.ceil((area.max[1] - area.min[1]) / cell - 1e-9));
  const pitch = (Math.max(5, Math.min(90, angle)) * Math.PI) / 180;
  const distance = height / Math.sin(pitch);
  // Vertical extent of a cell seen at this pitch, and its width; the fov covers both with a margin.
  const half = Math.max((cell / 2) * Math.sin(pitch), cell / 2 / aspect);
  const fov = Math.max(10, Math.min(100, ((2 * Math.atan((half * 1.15) / distance)) * 180) / Math.PI));
  const shots: SurveyShot[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const cx = area.min[0] + (column + 0.5) * cell;
      const cz = area.min[1] + (row + 0.5) * cell;
      const back = height / Math.tan(pitch);
      shots.push({
        label: `${columnName(column)}${row + 1} (${round(cx)}, ${round(cz)})`,
        camera: { position: round3([cx, groundY + height, cz + (back < 1e-3 ? 1e-3 : back)]), target: round3([cx, groundY, cz]), fov: round(fov) },
        cell: { column, row, center: [round(cx), round(cz)] },
      });
    }
  }
  return shots;
}

/** A, B, ..., Z, AA, AB, ... */
export function columnName(index: number): string {
  let name = '';
  let n = index;
  do {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return name;
}

/** Two views of a group's box: from the south-east and from the north-west, `angle` degrees from above. */
export function groupShots(name: string, groupId: string, b: Bounds, angle = 30, aspect = 4 / 3): SurveyShot[] {
  const pitch = (Math.max(0, Math.min(89, angle)) * Math.PI) / 180;
  const y = Math.tan(pitch) * Math.SQRT2;
  return [
    { label: `${name} SE`, camera: cameraForBounds(b, [1, y, 1], DEFAULT_FOV, aspect), groupId },
    { label: `${name} NW`, camera: cameraForBounds(b, [-1, y, -1], DEFAULT_FOV, aspect), groupId },
  ];
}
