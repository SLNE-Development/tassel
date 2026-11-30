// Draws contact sheets: the rendered pictures, a caption strip above each and text annotations on top.
import type { ComposeRequest } from '../core/agent/service';

const BACKGROUND = '#15191b';
const STRIP = '#232a2e';
const TEXT = '#e6e3da';
const PLATE = 'rgba(14, 17, 19, 0.78)';

async function decode(base64: string): Promise<ImageBitmap> {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
}

/** Cuts text to fit `width` pixels, ending in "…". */
function fit(context: CanvasRenderingContext2D, text: string, width: number): string {
  if (context.measureText(text).width <= width) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (context.measureText(`${text.slice(0, mid)}…`).width <= width) low = mid;
    else high = mid - 1;
  }
  return `${text.slice(0, low)}…`;
}

export async function composeSheet(request: ComposeRequest): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = request.width;
  canvas.height = request.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create a canvas for the contact sheet');
  context.fillStyle = BACKGROUND;
  context.fillRect(0, 0, request.width, request.height);
  const font = `500 ${request.fontSize}px system-ui, "Segoe UI", sans-serif`;
  for (const tile of request.tiles) {
    if (tile.base64) {
      const bitmap = await decode(tile.base64);
      context.drawImage(bitmap, tile.image.x, tile.image.y, tile.image.width, tile.image.height);
      bitmap.close();
    }
    if (request.labelHeight > 0) {
      context.fillStyle = STRIP;
      context.fillRect(tile.tile.x, tile.tile.y, tile.tile.width, request.labelHeight);
      context.fillStyle = TEXT;
      context.font = font;
      context.textBaseline = 'middle';
      context.fillText(fit(context, tile.label, tile.tile.width - 12), tile.tile.x + 6, tile.tile.y + request.labelHeight / 2);
    }
    if (tile.annotations?.length) {
      context.save();
      context.beginPath();
      context.rect(tile.image.x, tile.image.y, tile.image.width, tile.image.height);
      context.clip();
      context.font = `600 ${Math.max(10, request.fontSize - 1)}px system-ui, "Segoe UI", sans-serif`;
      context.textBaseline = 'middle';
      for (const note of tile.annotations) {
        const text = fit(context, note.text, tile.image.width * 0.6);
        const width = context.measureText(text).width + 10;
        const height = request.fontSize + 6;
        const x = Math.min(Math.max(note.x - width / 2, tile.image.x + 2), tile.image.x + tile.image.width - width - 2);
        const y = Math.max(note.y - height - 4, tile.image.y + 2);
        context.fillStyle = PLATE;
        context.beginPath();
        context.roundRect(x, y, width, height, 4);
        context.fill();
        context.fillStyle = note.color ?? TEXT;
        context.fillText(text, x + 5, y + height / 2);
        // A small tick to the point the label belongs to.
        context.fillStyle = note.color ?? TEXT;
        context.fillRect(note.x - 1, y + height, 2, Math.max(0, note.y - y - height));
      }
      context.restore();
    }
  }
  return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
}
