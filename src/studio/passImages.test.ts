import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { crc32 } from '../imaging/png';
import { toBase64 } from '../io/bytes';
import { encodePng, idColor } from './passImages';

/** Splits a PNG into its chunks and undoes the "up" filter of its rows. */
function decode(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks: { type: string; data: Uint8Array }[] = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + length);
    expect(view.getUint32(at + 8 + length)).toBe(crc32(png, at + 4, at + 8 + length));
    chunks.push({ type, data });
    at += 12 + length;
  }
  const header = new DataView(chunks[0].data.buffer, chunks[0].data.byteOffset, 13);
  const width = header.getUint32(0);
  const height = header.getUint32(4);
  const raw = inflateSync(chunks.find((c) => c.type === 'IDAT')!.data);
  const stride = raw.length / height - 1;
  const rows: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) row[i] = (raw[y * (stride + 1) + 1 + i] + (y > 0 ? rows[y - 1][i] : 0)) & 0xff;
    rows.push(row);
  }
  return { types: chunks.map((c) => c.type), width, height, bitDepth: chunks[0].data[8], colorType: chunks[0].data[9], rows };
}

describe('encodePng', () => {
  it('computes the CRC of PNG chunks', () => {
    expect(crc32(new TextEncoder().encode('IEND'), 0, 4)).toBe(0xae426082);
  });

  it('writes 16-bit greyscale samples big-endian', async () => {
    const png = await encodePng(3, 2, { channels: 1, bitDepth: 16 }, new Uint16Array([0, 1, 65535, 256, 300, 4660]));
    const d = decode(png);
    expect(d).toMatchObject({ types: ['IHDR', 'IDAT', 'IEND'], width: 3, height: 2, bitDepth: 16, colorType: 0 });
    expect([...d.rows[0]]).toEqual([0, 0, 0, 1, 255, 255]);
    expect([...d.rows[1]]).toEqual([1, 0, 1, 44, 0x12, 0x34]);
  });

  it('writes 8-bit RGB samples', async () => {
    const png = await encodePng(2, 1, { channels: 3, bitDepth: 8 }, new Uint8Array([255, 0, 16, 1, 2, 3]));
    const d = decode(png);
    expect(d).toMatchObject({ width: 2, height: 1, bitDepth: 8, colorType: 2 });
    expect([...d.rows[0]]).toEqual([255, 0, 16, 1, 2, 3]);
    await expect(encodePng(2, 2, { channels: 3, bitDepth: 8 }, new Uint8Array(3))).rejects.toThrow(/Expected 12 samples/);
  });

  it('turns bytes into base64', () => {
    expect(toBase64(new Uint8Array([1, 2, 3, 4, 5]))).toBe('AQIDBAU=');
  });
});

describe('idColor', () => {
  it('are distinct, never black, for thousands of objects', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 4096; i++) {
      const c = idColor(i);
      expect(c.every((v) => v >= 31 && v <= 255)).toBe(true);
      seen.add(c.join(','));
    }
    expect(seen.size).toBe(4096);
  });
});
