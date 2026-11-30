// What the studio commands need from outside core: files on disk, painting overlays with canvas 2D and
// mixing audio with WebAudio. Implemented by src/studio, registered at startup as `services.studio`.
import type { MixedAudio, MixPlan } from './audio';
import type { DrawItem } from './overlays';

/** One cell of a contact sheet. */
export interface SheetCell {
  /** PNG base64, or absent for an empty cell. */
  image?: string;
  /** Caption under the picture (the sentence). */
  caption: string;
  /** Small marker text above the caption, e.g. "12 · freigegeben". */
  label: string;
  approved: boolean;
}

export interface StudioService {
  /** Reads a text file (a scene .tessel or a format). Rejects with a clear English message. */
  readText(path: string): Promise<string>;
  /** Reads a binary file as base64. */
  readBinary(path: string): Promise<string>;
  /** Writes base64 data to a file (creating its folder). */
  writeBinary(path: string, base64: string): Promise<void>;
  /** A canvas (HTMLCanvasElement; opaque here) of this size, for pictures that do not go into a video. */
  createCanvas(width: number, height: number): unknown;
  /** Fills a canvas with a colour (frames without a shot). */
  fill(canvas: unknown, color: string): void;
  /** Paints overlay items over what the canvas shows. */
  paint(canvas: unknown, items: readonly DrawItem[]): void;
  /** The canvas as a PNG (base64), scaled to fit `maxWidth` if given. */
  toPng(canvas: unknown, maxWidth?: number): Promise<string>;
  /** Decodes the files of a mix plan and mixes them (OfflineAudioContext). */
  mix(plan: MixPlan): Promise<MixedAudio>;
  /** A contact sheet PNG: the cells in a grid with captions, a title on top. */
  contactSheet(title: string, cells: readonly SheetCell[], opts: { columns: number; cellWidth: number }): Promise<string>;
}
