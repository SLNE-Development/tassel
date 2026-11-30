// The studio service (core/studio/service.ts): files through the desktop backend, overlays painted with
// canvas 2D, the audio mix rendered with an OfflineAudioContext, contact sheets drawn on a canvas.
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { MixedAudio, MixPlan } from '../core/studio/audio';
import type { SheetCell, StudioService } from '../core/studio/service';
import { paintItems, layoutLines } from './painter';

function desktop(what: string): void {
  if (!isTauri()) throw new Error(`${what} needs the desktop app (files cannot be read or written in a plain browser)`);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const context2d = (canvas: unknown): CanvasRenderingContext2D => {
  const g = (canvas as HTMLCanvasElement).getContext('2d');
  if (!g) throw new Error('Could not draw on the canvas');
  return g;
};

function canvasPng(canvas: HTMLCanvasElement, maxWidth?: number): string {
  let source = canvas;
  if (maxWidth && canvas.width > maxWidth) {
    source = document.createElement('canvas');
    source.width = maxWidth;
    source.height = Math.max(1, Math.round((canvas.height * maxWidth) / canvas.width));
    context2d(source).drawImage(canvas, 0, 0, source.width, source.height);
  }
  return source.toDataURL('image/png').slice('data:image/png;base64,'.length);
}

async function readBinary(path: string): Promise<string> {
  desktop('Reading files');
  return invoke<string>('read_binary_file', { path });
}

async function mix(plan: MixPlan): Promise<MixedAudio> {
  const length = Math.max(1, Math.ceil(plan.duration * plan.sampleRate));
  const audio = new OfflineAudioContext(plan.channels, length, plan.sampleRate);
  const buffers = new Map<string, AudioBuffer>();
  for (const path of new Set(plan.clips.map((c) => c.path))) {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = base64ToBytes(await readBinary(path));
    } catch (error) {
      throw new Error(`The sound file "${path}" could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      buffers.set(path, await audio.decodeAudioData(bytes.buffer));
    } catch {
      throw new Error(`The sound file "${path}" could not be decoded (use wav, mp3, ogg, flac or m4a)`);
    }
  }
  for (const clip of plan.clips) {
    const buffer = buffers.get(clip.path)!;
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.loop = clip.loop;
    const gain = audio.createGain();
    gain.gain.value = clip.gain[0] ?? 1;
    const curveSeconds = (clip.gain.length - 1) / clip.curveRate;
    if (clip.gain.length > 1 && curveSeconds > 0) gain.gain.setValueCurveAtTime(Float32Array.from(clip.gain), clip.start, curveSeconds);
    source.connect(gain).connect(audio.destination);
    const end = clip.duration !== null ? clip.start + clip.duration : plan.duration;
    if (clip.loop) {
      source.start(clip.start, Math.min(clip.offset, buffer.duration));
      source.stop(Math.min(plan.duration, end));
    } else {
      source.start(clip.start, Math.min(clip.offset, buffer.duration), clip.duration ?? undefined);
    }
  }
  const rendered = await audio.startRendering();
  const channels: Float32Array[] = [];
  for (let c = 0; c < rendered.numberOfChannels; c++) channels.push(Float32Array.from(rendered.getChannelData(c)));
  return { sampleRate: rendered.sampleRate, channels };
}

async function decodePng(base64: string): Promise<ImageBitmap> {
  const blob = new Blob([base64ToBytes(base64)], { type: 'image/png' });
  return createImageBitmap(blob);
}

async function contactSheet(title: string, cells: readonly SheetCell[], opts: { columns: number; cellWidth: number }): Promise<string> {
  const images = await Promise.all(cells.map((c) => (c.image ? decodePng(c.image) : Promise.resolve(null))));
  const first = images.find((i) => i !== null);
  const cw = opts.cellWidth;
  const ch = first ? Math.round((cw * first.height) / first.width) : Math.round((cw * 16) / 9);
  const scale = cw / 270;
  const font = Math.round(13 * scale);
  const captionLines = 4;
  const captionH = Math.round(font * 1.3 * (captionLines + 1) + 10 * scale);
  const gap = Math.round(14 * scale);
  const titleH = Math.round(font * 2.6);
  const columns = Math.min(opts.columns, Math.max(1, cells.length));
  const rows = Math.ceil(cells.length / columns);
  const canvas = document.createElement('canvas');
  canvas.width = columns * cw + (columns + 1) * gap;
  canvas.height = titleH + rows * (ch + captionH) + (rows + 1) * gap;
  const g = context2d(canvas);
  g.fillStyle = '#f4f2ee';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#1b1b1b';
  g.font = `700 ${Math.round(font * 1.4)}px "Segoe UI", Arial, sans-serif`;
  g.textBaseline = 'middle';
  g.fillText(title, gap, titleH / 2 + gap / 2);
  cells.forEach((cell, i) => {
    const x = gap + (i % columns) * (cw + gap);
    const y = titleH + gap + Math.floor(i / columns) * (ch + captionH + gap);
    const image = images[i];
    g.fillStyle = '#d8d4cc';
    g.fillRect(x, y, cw, ch);
    if (image) g.drawImage(image, x, y, cw, ch);
    g.strokeStyle = cell.approved ? '#2fb344' : '#b9b3a8';
    g.lineWidth = Math.max(2, Math.round(3 * scale));
    g.strokeRect(x, y, cw, ch);
    g.fillStyle = cell.approved ? '#1f7a2e' : '#555049';
    g.font = `700 ${font}px "Segoe UI", Arial, sans-serif`;
    g.textBaseline = 'top';
    g.fillText(cell.label, x, y + ch + 6 * scale);
    g.fillStyle = '#1b1b1b';
    g.font = `${font}px "Segoe UI", Arial, sans-serif`;
    const lines = layoutLines((t) => g.measureText(t).width, [{ text: cell.caption, color: '#1b1b1b' }], cw);
    lines.slice(0, captionLines).forEach((line, n) => {
      let text = line.map((p) => p.text).join('');
      if (n === captionLines - 1 && lines.length > captionLines) text = `${text.trimEnd()} …`;
      g.fillText(text, x, y + ch + 6 * scale + font * 1.3 * (n + 1));
    });
  });
  images.forEach((i) => i?.close());
  return canvasPng(canvas);
}

export function createStudioService(): StudioService {
  return {
    async readText(path) {
      desktop('Reading files');
      return invoke<string>('read_text_file', { path });
    },
    readBinary,
    async writeBinary(path, base64) {
      desktop('Writing files');
      await invoke('write_binary_file', { path, base64 });
    },
    createCanvas(width, height) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
    fill(canvas, color) {
      const c = canvas as HTMLCanvasElement;
      const g = context2d(c);
      g.save();
      g.globalAlpha = 1;
      g.fillStyle = color;
      g.fillRect(0, 0, c.width, c.height);
      g.restore();
    },
    paint(canvas, items) {
      paintItems(context2d(canvas), items);
    },
    async toPng(canvas, maxWidth) {
      return canvasPng(canvas as HTMLCanvasElement, maxWidth);
    },
    mix,
    contactSheet,
  };
}
