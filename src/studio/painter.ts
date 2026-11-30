// Paints overlay draw lists (core/studio/overlays.ts) with canvas 2D: text boxes with wrapped, coloured
// words, outlines and rounded backgrounds; rectangles, lines and dots.
import type { DrawItem, TextRun } from '../core/studio/overlays';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type TextItem = Extract<DrawItem, { type: 'text' }>;

const fontOf = (item: Pick<TextItem, 'font' | 'size' | 'bold'>) => `${item.bold ? '700 ' : ''}${Math.max(1, item.size)}px "${item.font.replace(/"/g, '')}", "Segoe UI", Arial, sans-serif`;

interface Piece {
  text: string;
  color: string;
  width: number;
}

/** The runs broken into lines no wider than maxWidth (words stay whole; spaces at line starts are dropped). */
export function layoutLines(measure: (text: string) => number, runs: readonly TextRun[], maxWidth: number | null): Piece[][] {
  const lines: Piece[][] = [[]];
  let width = 0;
  for (const run of runs) {
    for (const token of run.text.split(/(\s+)/)) {
      if (token === '') continue;
      const space = /^\s+$/.test(token);
      const line = lines[lines.length - 1];
      if (space && line.length === 0) continue;
      const w = measure(token);
      if (!space && maxWidth !== null && width + w > maxWidth && line.length > 0) {
        // Trailing spaces of the full line do not count.
        while (line.length > 0 && /^\s+$/.test(line[line.length - 1].text)) line.pop();
        lines.push([{ text: token, color: run.color, width: w }]);
        width = w;
        continue;
      }
      line.push({ text: token, color: run.color, width: w });
      width += w;
    }
  }
  return lines.filter((l, i) => l.length > 0 || i === 0);
}

function roundRect(g: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  if ('roundRect' in g && typeof g.roundRect === 'function') g.roundRect(x, y, w, h, radius);
  else g.rect(x, y, w, h);
}

function paintText(g: Ctx, item: TextItem): void {
  g.font = fontOf(item);
  const lines = layoutLines((t) => g.measureText(t).width, item.runs, item.maxWidth);
  const lineHeight = item.size * 1.22;
  const widths = lines.map((l) => l.reduce((s, p) => s + p.width, 0));
  const textWidth = Math.max(0, ...widths);
  const pad = item.box?.padding ?? 0;
  const w = textWidth + pad * 2;
  const h = lines.length * lineHeight + pad * 2;
  const x = item.align === 'center' ? item.x - w / 2 : item.align === 'right' ? item.x - w : item.x;
  const y = item.baseline === 'middle' ? item.y - h / 2 : item.baseline === 'bottom' ? item.y - h : item.y;
  if (item.box) {
    g.fillStyle = item.box.background;
    roundRect(g, x, y, w, h, item.box.radius);
    g.fill();
  }
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.lineJoin = 'round';
  lines.forEach((line, i) => {
    let cx = x + pad + (item.align === 'left' ? 0 : item.align === 'right' ? textWidth - widths[i] : (textWidth - widths[i]) / 2);
    const cy = y + pad + lineHeight * (i + 0.5);
    for (const piece of line) {
      if (item.outline && item.outlineWidth > 0) {
        g.strokeStyle = item.outline;
        g.lineWidth = item.outlineWidth * 2;
        g.strokeText(piece.text, cx, cy);
      }
      g.fillStyle = piece.color;
      g.fillText(piece.text, cx, cy);
      cx += piece.width;
    }
  });
}

/** Paints the items in order onto the context. */
export function paintItems(g: Ctx, items: readonly DrawItem[]): void {
  for (const item of items) {
    g.save();
    g.globalAlpha = Math.max(0, Math.min(1, item.alpha));
    switch (item.type) {
      case 'rect':
        g.fillStyle = item.color;
        roundRect(g, item.x, item.y, item.w, item.h, item.radius);
        g.fill();
        break;
      case 'line':
        if (item.points.length > 1) {
          g.strokeStyle = item.color;
          g.lineWidth = item.width;
          g.lineCap = 'round';
          g.beginPath();
          g.moveTo(item.points[0][0], item.points[0][1]);
          for (const [px, py] of item.points.slice(1)) g.lineTo(px, py);
          g.stroke();
        }
        break;
      case 'circle':
        g.fillStyle = item.color;
        g.beginPath();
        g.arc(item.x, item.y, item.r, 0, Math.PI * 2);
        g.fill();
        break;
      case 'text':
        paintText(g, item);
        break;
    }
    g.restore();
  }
}
