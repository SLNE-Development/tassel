// What the extra images of a picture (passes.ts) need besides the renderer: a PNG encoder for 16-bit
// greyscale depth images and 8-bit RGB object-id masks, which a canvas cannot write (it has 8 bits and
// premultiplies), and the colours of the mask. DOM-free.
import { crc32 } from '../imaging/png';

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export type PngKind = { channels: 1; bitDepth: 16 } | { channels: 3; bitDepth: 8 };

/**
 * Encodes rows of samples top to bottom: for 16-bit greyscale one Uint16 per pixel, for 8-bit RGB three
 * bytes per pixel. Every row gets filter 0 (none) except that "up" filtering is used, which suits the
 * smooth depth images and the flat id masks equally.
 */
export async function encodePng(width: number, height: number, kind: PngKind, samples: Uint16Array | Uint8Array): Promise<Uint8Array> {
  const bytesPerPixel = kind.channels * (kind.bitDepth / 8);
  const stride = width * bytesPerPixel;
  if (samples.length !== width * height * kind.channels) throw new Error(`Expected ${width * height * kind.channels} samples, got ${samples.length}`);
  // Raw bytes in network order, one filter byte before every row.
  const raw = new Uint8Array((stride + 1) * height);
  const row = new Uint8Array(stride);
  const previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    if (kind.bitDepth === 16) {
      for (let x = 0; x < width; x++) {
        const v = (samples as Uint16Array)[y * width + x];
        row[x * 2] = v >>> 8;
        row[x * 2 + 1] = v & 0xff;
      }
    } else {
      row.set((samples as Uint8Array).subarray(y * stride, (y + 1) * stride));
    }
    const offset = y * (stride + 1);
    raw[offset] = 2; // "up"
    for (let i = 0; i < stride; i++) raw[offset + 1 + i] = (row[i] - previous[i]) & 0xff;
    previous.set(row);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = kind.bitDepth;
  header[9] = kind.channels === 1 ? 0 : 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * The colour of the n-th object (0-based) in the id mask, as [r, g, b] bytes: hues that are far apart for
 * neighbouring indices, never black (the background) and distinct for the first 4096 objects.
 */
export function idColor(index: number): [number, number, number] {
  // 16 x 16 x 16 levels from 31 to 255, walked with large co-prime strides so neighbours differ strongly.
  const n = index % 4096;
  const a = (n * 7) % 16;
  const b = (Math.floor(n / 16) * 11 + n * 3) % 16;
  const c = (Math.floor(n / 256) * 5 + n * 13) % 16;
  const level = (k: number) => 31 + k * 15 - (k > 0 ? 1 : 0);
  return [level(a), level(b), level(c)];
}
