// A small PNG encoder for the extra outputs of a video: 16-bit greyscale depth images and 8-bit RGB
// object-id masks, which a canvas cannot write (it has 8 bits and premultiplies). The compression is
// the platform's own (CompressionStream "deflate" is the zlib format PNG wants).

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 as PNG chunks use it. */
export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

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

/** Base64 of bytes (no data: prefix). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
