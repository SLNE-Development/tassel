// Overlays of one frame as a list of things to draw (text boxes, rectangles, lines, dots) in pixels of
// the frame. Pure: the studio service paints the list with canvas 2D over the rendered picture. Name tags
// follow a 3D point or object: it is projected with the camera the frame was rendered with.
import { own } from '../state';
import type { DocState, Vec3 } from '../types';
import type { ResolvedEpisode, ResolvedOverlay } from './episode';
import { overlayStyle, ruleColor } from './styles';
import type { Episode, OverlayStyle, SeriesFormat, ShotCamera } from './types';

export interface TextRun {
  text: string;
  color: string;
}

export type DrawItem =
  | { type: 'rect'; x: number; y: number; w: number; h: number; color: string; radius: number; alpha: number }
  | {
      type: 'text';
      /** Where the box is anchored: `align` / `baseline` say which point of the box (x, y) is. */
      x: number;
      y: number;
      align: 'left' | 'center' | 'right';
      baseline: 'top' | 'middle' | 'bottom';
      /** Lines are wrapped at this width (pixels); null = no wrapping. */
      maxWidth: number | null;
      runs: TextRun[];
      font: string;
      size: number;
      bold: boolean;
      outline: string | null;
      outlineWidth: number;
      box: { background: string; padding: number; radius: number } | null;
      alpha: number;
    }
  | { type: 'line'; points: [number, number][]; color: string; width: number; alpha: number }
  | { type: 'circle'; x: number; y: number; r: number; color: string; alpha: number };

/** A world point on the frame: pixels from the top left, `depth` in meters along the view direction. */
export interface Projected {
  x: number;
  y: number;
  depth: number;
  /** In front of the camera and inside the frame. */
  visible: boolean;
}

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (v: readonly number[]): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/**
 * Projects a world point with a perspective camera that looks from `position` at `target` with Y up and a
 * vertical field of view of `fov` degrees (as the viewport's cameras), onto a frame of width x height pixels.
 */
export function projectPoint(camera: ShotCamera, point: Vec3, width: number, height: number): Projected {
  const forward = normalize(sub(camera.target, camera.position));
  // Looking straight up or down: the screen's up is then -Z / +Z (as three.js' lookAt does it).
  let right = cross(forward, [0, 1, 0]);
  if (Math.hypot(...right) < 1e-6) right = cross(forward, [0, 0, forward[1] > 0 ? 1 : -1]);
  right = normalize(right);
  const up = cross(right, forward);
  const d = sub(point, camera.position);
  const depth = dot(d, forward);
  const tan = Math.tan(((camera.fov * Math.PI) / 180) / 2);
  const aspect = width / height;
  const safe = depth > 1e-6 ? depth : 1e-6;
  const ndcX = dot(d, right) / (safe * tan * aspect);
  const ndcY = dot(d, up) / (safe * tan);
  const x = ((ndcX + 1) / 2) * width;
  const y = ((1 - ndcY) / 2) * height;
  return { x, y, depth, visible: depth > 0.01 && ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1 };
}

/** World position of a scene object by id or name (its origin), or null. */
export function objectPosition(scene: DocState, ref: string): Vec3 | null {
  const object = own(scene.objects, ref) ?? Object.values(scene.objects).find((o) => o.name === ref);
  if (object) return object.transform.position;
  // A group: the middle of its objects' origins.
  const group = own(scene.groups, ref) ?? Object.values(scene.groups).find((g) => g.name === ref);
  if (!group) return null;
  const members = Object.values(scene.objects).filter((o) => o.groupId === group.id);
  if (members.length === 0) return null;
  const sum = members.reduce((acc, o) => [acc[0] + o.transform.position[0], acc[1] + o.transform.position[1], acc[2] + o.transform.position[2]], [0, 0, 0]);
  return [sum[0] / members.length, sum[1] / members.length, sum[2] / members.length];
}

/** What `overlayItems` needs to know about the frame. */
export interface OverlayFrame {
  /** Episode time in seconds. */
  t: number;
  width: number;
  height: number;
  /** The camera the picture was rendered with, and the scene as it was drawn; null in a gap between shots. */
  camera: ShotCamera | null;
  scene: DocState | null;
}

const FADE = 0.15;
const alphaOf = (o: ResolvedOverlay, t: number) => Math.max(0, Math.min(1, (t - o.start) / FADE, (o.end - t) / FADE));
const upper = (text: string, style: OverlayStyle) => (style.uppercase ? text.toLocaleUpperCase('de-DE') : text);

function textItem(style: OverlayStyle, scale: number, x: number, y: number, runs: TextRun[], opts: Partial<Extract<DrawItem, { type: 'text' }>> = {}): DrawItem {
  return {
    type: 'text',
    x,
    y,
    align: 'center',
    baseline: 'middle',
    maxWidth: null,
    runs,
    font: style.font,
    size: style.size * scale,
    bold: style.bold,
    outline: style.outline,
    outlineWidth: style.outlineWidth * scale,
    box: style.background ? { background: style.background, padding: style.padding * scale, radius: style.radius * scale } : null,
    alpha: 1,
    ...opts,
  };
}

/** Words of a text as runs coloured by the style's rules (spaces kept). */
function ruleRuns(text: string, style: OverlayStyle, highlight?: (index: number) => boolean): TextRun[] {
  const runs: TextRun[] = [];
  let index = 0;
  for (const part of upper(text, style).split(/(\s+)/)) {
    if (part === '') continue;
    if (/^\s+$/.test(part)) {
      runs.push({ text: part, color: style.color });
      continue;
    }
    runs.push({ text: part, color: highlight?.(index) ? style.accent : (ruleColor(part, style) ?? style.color) });
    index++;
  }
  return runs;
}

function subtitleItems(o: ResolvedOverlay, episode: Episode, style: OverlayStyle, f: OverlayFrame, scale: number): DrawItem[] {
  const sentence = episode.timing.sentences.find((s) => s.t0 <= f.t && f.t < s.t1);
  const text = o.text ?? sentence?.text;
  if (!text) return [];
  let highlight: ((index: number) => boolean) | undefined;
  if ((o.mode ?? 'words') === 'words' && sentence && o.text === undefined) {
    // The words of this sentence in order; the one being spoken is highlighted.
    const words = episode.timing.words.filter((w) => w.t >= sentence.t0 - 0.05 && w.t < sentence.t1);
    const spoken = words.findIndex((w) => w.t <= f.t && f.t < w.t + Math.max(w.d, 0.05));
    if (spoken >= 0) highlight = (index) => index === spoken;
  }
  return [textItem(style, scale, f.width / 2, style.y * f.height, ruleRuns(text, style, highlight), { maxWidth: f.width * 0.86, alpha: 1 })];
}

function nametagItems(o: ResolvedOverlay, style: OverlayStyle, f: OverlayFrame, scale: number, alpha: number): DrawItem[] {
  if (!f.camera || !o.text) return [];
  let point: Vec3 | null = o.point ?? null;
  if (!point && o.object && f.scene) {
    const at = objectPosition(f.scene, o.object);
    if (at) {
      const off = o.offset ?? [0, 0.4, 0];
      point = [at[0] + off[0], at[1] + off[1], at[2] + off[2]];
    }
  }
  if (!point) return [];
  const p = projectPoint(f.camera, point, f.width, f.height);
  if (!p.visible) return [];
  const lift = 70 * scale;
  return [
    { type: 'line', points: [[p.x, p.y], [p.x, p.y - lift]], color: style.background ?? style.color, width: 4 * scale, alpha },
    { type: 'circle', x: p.x, y: p.y, r: 8 * scale, color: style.accent, alpha },
    textItem(style, scale, p.x, p.y - lift, ruleRuns(o.text, style), { baseline: 'bottom', alpha }),
  ];
}

function progressItems(o: ResolvedOverlay, style: OverlayStyle, f: OverlayFrame, scale: number, alpha: number): DrawItem[] {
  const steps = o.steps ?? [];
  if (steps.length === 0) return [];
  const current = Math.min(steps.length - 1, o.current ?? 0);
  const dim = `${style.color.slice(0, 7)}88`;
  const runs: TextRun[] = [];
  steps.forEach((step, i) => {
    if (i > 0) runs.push({ text: '  ›  ', color: dim });
    runs.push({ text: upper(step, style), color: i === current ? style.accent : i < current ? style.color : dim });
  });
  const y = style.y * f.height;
  const barWidth = f.width * 0.7;
  const barY = y + style.size * scale * 0.9 + style.padding * scale;
  const barH = 8 * scale;
  return [
    textItem(style, scale, f.width / 2, y, runs, { maxWidth: f.width * 0.9, alpha }),
    { type: 'rect', x: (f.width - barWidth) / 2, y: barY, w: barWidth, h: barH, color: dim, radius: barH / 2, alpha },
    { type: 'rect', x: (f.width - barWidth) / 2, y: barY, w: (barWidth * (current + 1)) / steps.length, h: barH, color: style.accent, radius: barH / 2, alpha },
  ];
}

function questionItems(o: ResolvedOverlay, style: OverlayStyle, f: OverlayFrame, scale: number, alpha: number): DrawItem[] {
  const items: DrawItem[] = [];
  const y = style.y * f.height;
  if (o.text) items.push(textItem(style, scale, f.width / 2, y, ruleRuns(o.text, style), { maxWidth: f.width * 0.8, baseline: 'bottom', alpha }));
  const revealed = o.reveal !== undefined && f.t >= o.reveal;
  const step = (style.size * 1.25 + style.padding * 1.4) * scale;
  (o.answers ?? []).forEach((answer, i) => {
    const correct = revealed && i === o.correct;
    const answerStyle: OverlayStyle = { ...style, size: style.size * 0.8, background: correct ? style.accent : style.background, color: correct ? '#ffffff' : style.color };
    const label = `${String.fromCharCode(65 + i)})  ${answer}`;
    items.push(textItem(answerStyle, scale, f.width / 2, y + step * 0.9 + i * step, ruleRuns(label, answerStyle), { maxWidth: f.width * 0.8, baseline: 'top', alpha: revealed && !correct ? alpha * 0.55 : alpha }));
  });
  return items;
}

function titleItems(text: string, style: OverlayStyle, f: OverlayFrame, scale: number, alpha: number): DrawItem[] {
  return [
    { type: 'rect', x: 0, y: 0, w: f.width, h: f.height, color: style.background ?? '#000000ff', radius: 0, alpha },
    textItem({ ...style, background: null }, scale, f.width / 2, style.y * f.height, ruleRuns(text, style), { maxWidth: f.width * 0.84, alpha }),
  ];
}

/** The title cards of the series format (intro and outro) as overlays of the episode. */
export function formatCards(format: SeriesFormat | null, duration: number): ResolvedOverlay[] {
  const out: ResolvedOverlay[] = [];
  if (format?.intro && format.intro.seconds > 0) {
    out.push({ id: 'format-intro', kind: 'title', from: 0, to: format.intro.seconds, start: 0, end: format.intro.seconds, text: format.intro.text, style: { background: format.intro.background } });
  }
  if (format?.outro && format.outro.seconds > 0) {
    const start = Math.max(0, duration - format.outro.seconds);
    out.push({ id: 'format-outro', kind: 'title', from: start, to: duration, start, end: duration, text: format.outro.text, style: { background: format.outro.background } });
  }
  return out;
}

/** Everything drawn over the picture at time `f.t`, in drawing order (overlays in episode order, title cards last). */
export function overlayItems(episode: Episode, resolved: Pick<ResolvedEpisode, 'overlays' | 'duration'>, format: SeriesFormat | null, f: OverlayFrame): DrawItem[] {
  const scale = f.width / 1080;
  const items: DrawItem[] = [];
  for (const o of [...resolved.overlays, ...formatCards(format, resolved.duration)]) {
    if (f.t < o.start || f.t >= o.end) continue;
    const style = overlayStyle(o, format);
    const alpha = alphaOf(o, f.t);
    switch (o.kind) {
      case 'subtitles':
        items.push(...subtitleItems(o, episode, style, f, scale));
        break;
      case 'label':
        if (o.text) items.push(textItem(style, scale, (o.x ?? 0.5) * f.width, (o.y ?? style.y) * f.height, ruleRuns(o.text, style), { maxWidth: f.width * 0.9, alpha }));
        break;
      case 'nametag':
        items.push(...nametagItems(o, style, f, scale, alpha));
        break;
      case 'progress':
        items.push(...progressItems(o, style, f, scale, alpha));
        break;
      case 'question':
        items.push(...questionItems(o, style, f, scale, alpha));
        break;
      case 'title':
        if (o.text) items.push(...titleItems(o.text, style, f, scale, alpha));
        break;
    }
  }
  return items;
}
