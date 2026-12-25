import { isMinecraft } from '../../core/formats';
import { selectDocState, useApp } from '../../app/store';
import { pixelMirror } from '../../core/commands/pixelPaint';
import { frameHeight } from '../../core/minecraft/paintRegions';
import type { PixelOp, PixelPaint, PixelRect, Px, SelectionShape, SelectMode } from '../../core/pixelOps';
import type { CuboidFaceName, Texture } from '../../core/types';
import { maskToShape, rgbToHex, selectionMask } from '../../imaging/pixelArt';
import { wrapStroke } from './editorMath';
import { pixelSession } from './pixelSession';
import { shownFrame, usePixel, type PixelSelection, type PixelTool, type PixelUiState } from './pixelStore';

// The pixel tools, shared by the 2D texture editor and the 3D view: both translate the pointer into texture
// pixels and hand it to the one controller, which previews in the pixel session and commits one command
// (one undo step) per drag or click.

/** The pointer in texture pixels (fractional; the pixel is the floor), with what the view knows about it. */
export interface PixelPointer {
  readonly x: number;
  readonly y: number;
  /** 0 left, 2 right. */
  readonly button: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  /** The 2D editor's tiled view: a stroke's positions go on beyond the edges of the tile it began in. */
  readonly tiled?: boolean;
  /** The 3D view: the element face under the pointer. */
  readonly face?: { readonly elementId: string; readonly face: CuboidFaceName };
}

/** The image a drag started on, taken once: playback, agents and undo can change what is shown before the release. */
interface Target {
  readonly docId: string;
  readonly textureId: string;
  readonly layerId: string | null;
  readonly frame: number;
  /** The frame's rectangle; undefined on a still texture, which has nothing to keep inside. */
  readonly within?: PixelRect;
}

type Drag = { readonly on: Target } & (
  | { kind: 'stroke'; tool: 'brush' | 'eraser' | 'copy'; points: Px[]; breaks: number[]; face: string | null; offset?: Px; tile?: PixelRect }
  | { kind: 'span'; tool: 'shape' | 'gradient'; from: Px; to: Px; shift: boolean }
  | { kind: 'select'; from: Px; to: Px; points: Px[]; mode: SelectMode; base: PixelSelection | null }
  | { kind: 'move'; from: Px; dx: number; dy: number; copy: boolean; selection: SelectionShape[] }
);

const pixelOf = (p: PixelPointer): Px => [Math.floor(p.x), Math.floor(p.y)];

function paintOf(ui: PixelUiState, erase: boolean, color = ui.primary): PixelPaint {
  return { color, opacity: ui.opacity, blend: ui.blend, lockAlpha: ui.lockAlpha, erase };
}

/** Which of the shared paint switches change what a tool does: the ones its options have to show. */
export function toolOptions(tool: PixelTool): { lockAlpha: boolean; eraseMode: boolean } {
  return {
    lockAlpha: tool === 'brush' || tool === 'eraser' || tool === 'fill' || tool === 'shape' || tool === 'gradient' || tool === 'copy',
    // The eraser always erases, so it has nothing to switch.
    eraseMode: tool === 'brush' || tool === 'fill' || tool === 'shape',
  };
}

/** Masks are replaced, never changed, so their shape is made once: a preview asks for it with every position. */
const maskShapes = new WeakMap<Uint8Array, SelectionShape | null>();

/** The selection as the commands take it (undefined: nothing selected = everywhere). */
export function selectionParam(ui: Pick<PixelUiState, 'selection'> = usePixel.getState(), texture: Pick<Texture, 'id' | 'width' | 'height'> | null | undefined = pixelSession.texture): SelectionShape[] | undefined {
  const sel = ui.selection;
  if (!sel || !texture || sel.textureId !== texture.id || sel.width !== texture.width || sel.height !== texture.height) return undefined;
  let shape = maskShapes.get(sel.mask);
  if (shape === undefined) maskShapes.set(sel.mask, (shape = maskToShape(sel.mask, sel.width, sel.height)));
  return shape ? [shape] : undefined;
}

/**
 * What an image adjustment works on: the selection, else the shown frame of an animated texture (undefined:
 * everything).
 */
export function adjustSelection(ui: Pick<PixelUiState, 'selection'>, texture: Texture | null | undefined): SelectionShape[] | undefined {
  const selection = selectionParam(ui, texture);
  if (selection || !texture?.animation) return selection;
  return [{ shape: 'rect', ...frameRect(texture)!, mode: 'replace' }];
}

/** The shown frame of an animated texture; undefined for a still one. */
const shownWithin = (): PixelRect | undefined => (pixelSession.texture?.animation ? frameRect()! : undefined);

function insideFrame(selection: SelectionShape[] | undefined, within: PixelRect | undefined): SelectionShape[] | undefined {
  if (!within) return selection;
  // Never an empty list, which would mean everywhere: a selection in another frame leaves nothing to change.
  return [...(selection ?? []), { shape: 'rect', ...within, mode: selection ? 'intersect' : 'replace' }];
}

/** What the tools are limited to: the selection, and on an animated texture only ever the shown frame of it. */
export function toolSelection(ui: Pick<PixelUiState, 'selection'> = usePixel.getState()): SelectionShape[] | undefined {
  return insideFrame(selectionParam(ui), shownWithin());
}

/** The mirror parameter of the commands, from the store (undefined when off). */
function mirrorParam(ui: PixelUiState): { axes: ('x' | 'z')[]; mode: 'global' | 'local'; image: boolean } | undefined {
  if (!ui.mirror.enabled) return undefined;
  const minecraft = isMinecraft(selectDocState(useApp.getState()));
  const axes = minecraft ? [...ui.mirror.axes] : [];
  if (axes.length === 0 && !ui.mirror.image) return undefined;
  return { axes, mode: ui.mirror.mode, image: ui.mirror.image };
}

/** Constrains a span to a square (Shift), keeping the start where it is. */
function square(from: Px, to: Px): Px {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const d = Math.max(Math.abs(dx), Math.abs(dy));
  return [from[0] + Math.sign(dx || 1) * d, from[1] + Math.sign(dy || 1) * d];
}

const rectBetween = (a: Px, b: Px): PixelRect => ({
  x: Math.min(a[0], b[0]),
  y: Math.min(a[1], b[1]),
  width: Math.abs(a[0] - b[0]) + 1,
  height: Math.abs(a[1] - b[1]) + 1,
});

/** Counts the selections the user made or cleared: a wand still waiting for a fill gives way to a later one. */
let selectionChoice = 0;

class PixelToolController {
  private drag: Drag | null = null;
  /** Where the last stroke ended and on what: Shift+click draws a straight line from there, on the same target. */
  private lastPoint: { at: Px; on: Target } | null = null;

  get active(): boolean {
    return this.drag !== null;
  }

  private frame(): number {
    return shownFrame(pixelSession.texture ?? undefined);
  }

  private target(): Target {
    return { docId: useApp.getState().activeDocId, textureId: pixelSession.texture!.id, layerId: pixelSession.layerId, frame: this.frame(), within: shownWithin() };
  }

  /** What a stroke of the tiled view wraps into: the frame it began in. */
  private tile(p: PixelPointer, on: Target): PixelRect | undefined {
    if (!p.tiled) return undefined;
    return { x: 0, y: on.within?.y ?? 0, width: pixelSession.width, height: on.within?.height ?? pixelSession.height };
  }

  /** False once the drag's image is not the one chosen and loaded any more. A repainted texture still is. */
  private stillOn(on: Target): boolean {
    // The document counts too: texture ids repeat across documents (a project opened twice).
    return useApp.getState().activeDocId === on.docId && pixelSession.onTarget && pixelSession.texture?.id === on.textureId && pixelSession.layerId === on.layerId;
  }

  /** The pointer's pixel in the drag's frame: the views offset it by the frame shown now, which may be another one. */
  private dragPixel(p: PixelPointer, on: Target): Px {
    const [x, y] = pixelOf(p);
    const now = shownWithin();
    return on.within && now ? [x, y - now.y + on.within.y] : [x, y];
  }

  /** Alt+click (or the picker tool): takes the colour under the pointer. Right button: the secondary colour. */
  private pick(p: PixelPointer): void {
    const rgba = pixelSession.sample(p.x, p.y);
    if (!rgba || rgba[3] === 0) return;
    const color = rgbToHex(rgba[0], rgba[1], rgba[2]);
    usePixel.setState(p.button === 2 ? { secondary: color } : { primary: color });
  }

  down(p: PixelPointer): void {
    // Commits may still be under way; a preview (another drag, an adjustment dialog) may not.
    if (!pixelSession.texture || pixelSession.previewing || !pixelSession.onTarget) return;
    const ui = usePixel.getState();
    const at = pixelOf(p);
    if (ui.tool === 'picker' || (p.alt && ui.tool !== 'select' && ui.tool !== 'move')) {
      this.pick(p);
      return;
    }
    if (p.button !== 0) return;
    const on = this.target();
    const last = this.lastPoint;
    const sameImage = last?.on.docId === on.docId && last.on.textureId === on.textureId && last.on.frame === on.frame;
    switch (ui.tool) {
      case 'brush':
      case 'eraser': {
        const line = p.shift && last && sameImage;
        const points: Px[] = line ? [last.at, at] : [at];
        // A Shift+click line stays inside the texture: it is drawn between two of its pixels.
        this.drag = { on, kind: 'stroke', tool: ui.tool, points, breaks: [], face: p.face ? `${p.face.elementId}/${p.face.face}` : null, tile: line ? undefined : this.tile(p, on) };
        break;
      }
      case 'copy': {
        if (p.ctrl) {
          this.setCopySource(at);
          return;
        }
        const source = ui.copySource;
        if (!source) return;
        const offset: Px | undefined = ui.copyMode === 'copy' ? [source.at[0] - at[0], source.at[1] - at[1]] : undefined;
        this.drag = { on, kind: 'stroke', tool: 'copy', points: [at], breaks: [], face: p.face ? `${p.face.elementId}/${p.face.face}` : null, offset, tile: this.tile(p, on) };
        break;
      }
      case 'fill':
        void this.fill(p, at);
        return;
      case 'shape':
      case 'gradient':
        this.drag = { on, kind: 'span', tool: ui.tool, from: at, to: at, shift: p.shift };
        break;
      case 'select': {
        const mode: SelectMode = p.shift ? 'add' : p.ctrl || p.alt ? 'subtract' : ui.selectMode;
        // Adding and subtracting build on what was chosen before, so those do not replace it.
        if (mode === 'replace' || (ui.selectKind !== 'wand' && ui.selectKind !== 'color')) selectionChoice++;
        if (ui.selectKind === 'wand' || ui.selectKind === 'color') {
          const shape: SelectionShape = { shape: ui.selectKind, x: at[0], y: at[1], tolerance: ui.tolerance };
          const known = pixelSession.known();
          if (!known) this.applySelection(shape, mode, ui.selection);
          // A fill on its way changes the pixels the colours are read from.
          else {
            const choice = selectionChoice;
            void known.then(() => choice === selectionChoice && this.stillOn(on) && this.applySelection(shape, mode, usePixel.getState().selection));
          }
          return;
        }
        this.drag = { on, kind: 'select', from: at, to: at, points: [at], mode, base: ui.selection };
        this.updateSelection();
        return;
      }
      case 'move': {
        const selection = toolSelection(ui) ?? [{ shape: 'rect', x: 0, y: 0, width: pixelSession.width, height: pixelSession.height }];
        this.drag = { on, kind: 'move', from: at, dx: 0, dy: 0, copy: p.ctrl || p.alt, selection };
        break;
      }
    }
    // The frame under the pointer stays while it is painted on.
    usePixel.setState({ playing: false });
    this.preview();
  }

  move(p: PixelPointer): void {
    const drag = this.drag;
    if (!drag) return;
    if (!this.stillOn(drag.on)) return this.cancel();
    const at = this.dragPixel(p, drag.on);
    if (drag.kind === 'stroke') {
      const last = drag.points[drag.points.length - 1];
      const face = p.face ? `${p.face.elementId}/${p.face.face}` : null;
      // In the 3D view a stroke does not connect across faces: their pixels are not neighbours in the texture.
      if (face !== drag.face) {
        drag.face = face;
        drag.breaks.push(drag.points.length);
        drag.points.push(at);
      } else if (last[0] !== at[0] || last[1] !== at[1]) {
        drag.points.push(at);
      } else return;
    } else if (drag.kind === 'span') {
      drag.to = p.shift ? square(drag.from, at) : at;
      drag.shift = p.shift;
    } else if (drag.kind === 'select') {
      const last = drag.points[drag.points.length - 1];
      if (last[0] === at[0] && last[1] === at[1]) return;
      drag.to = p.shift && usePixel.getState().selectKind !== 'lasso' ? square(drag.from, at) : at;
      drag.points.push(at);
      this.updateSelection();
      return;
    } else {
      drag.dx = at[0] - drag.from[0];
      drag.dy = at[1] - drag.from[1];
    }
    this.preview();
  }

  up(): void {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (drag.kind === 'select') return;
    if (!this.stillOn(drag.on)) {
      pixelSession.show(null);
      return;
    }
    const ui = usePixel.getState();
    const commit = this.command(drag, ui);
    const op = commit && this.op(commit);
    if (!commit) {
      pixelSession.show(null);
      return;
    }
    if (drag.kind === 'stroke') {
      const points = commit.params.points as Px[];
      this.lastPoint = { at: points[points.length - 1], on: drag.on };
    }
    if (drag.kind === 'move' && ui.selection) this.shiftSelection(drag.dx, drag.dy, drag.on.within);
    pixelSession.release();
    void pixelSession.commit(commit.id, commit.params, op);
  }

  cancel(): void {
    if (!this.drag) return;
    this.drag = null;
    pixelSession.show(null);
  }

  // ---------------------------------------------------------------- ops

  /** The command a drag ends with, and its parameters. */
  private command(drag: Drag, ui: PixelUiState): { id: string; params: Record<string, unknown> } | null {
    const selection = insideFrame(selectionParam(ui), drag.on.within);
    const { frame } = drag.on;
    const common = { ...(selection ? { selection } : {}) };
    switch (drag.kind) {
      case 'stroke': {
        const perfect = drag.tool !== 'copy' && ui.pixelPerfect;
        const path = drag.tile ? wrapStroke(drag.points, drag.breaks, drag.tile, perfect && ui.size === 1) : drag;
        const lines = { points: path.points, ...(path.breaks.length ? { breaks: path.breaks } : {}), size: ui.size, shape: ui.shape };
        if (drag.tool === 'copy') {
          const source = ui.copySource!;
          return {
            id: 'paint.copy_brush',
            params: { mode: ui.copyMode, ...lines, ...(drag.offset ? { offset: drag.offset } : { source: source.rect }), opacity: ui.opacity, blend: ui.blend, lockAlpha: ui.lockAlpha, ...common },
          };
        }
        const mirror = mirrorParam(ui);
        return {
          id: 'paint.pixel_stroke',
          params: { ...lines, pixelPerfect: perfect && !drag.tile, ...paintOf(ui, drag.tool === 'eraser' || ui.eraseMode), ...(mirror ? { mirror, frame } : {}), ...common },
        };
      }
      case 'span': {
        if (drag.tool === 'gradient') {
          return { id: 'paint.gradient', params: { from: drag.from, to: drag.to, colors: [ui.primary, ui.secondary], opacity: ui.opacity, blend: ui.blend, lockAlpha: ui.lockAlpha, ...common } };
        }
        const mirror = mirrorParam(ui);
        return {
          id: 'paint.shape',
          params: { shape: ui.shapeKind, from: drag.from, to: drag.to, filled: ui.shapeFilled, lineWidth: ui.lineWidth, ...paintOf(ui, ui.eraseMode), ...(mirror ? { mirror, frame } : {}), ...common },
        };
      }
      case 'move':
        if (drag.dx === 0 && drag.dy === 0) return null;
        return { id: 'paint.move_pixels', params: { selection: drag.selection, dx: drag.dx, dy: drag.dy, copy: drag.copy, ...(drag.on.within ? { within: drag.on.within } : {}) } };
      default:
        return null;
    }
  }

  /** Shows the drag so far. Its op is made when the session draws it, not with every position. */
  private preview(): void {
    const drag = this.drag;
    if (!drag) return;
    pixelSession.show(() => {
      const cmd = this.command(drag, usePixel.getState());
      return cmd && this.op(cmd);
    });
  }

  /** What the command will do to the layer, for the preview: the same op the command builds. */
  private op(cmd: { id: string; params: Record<string, unknown> }): PixelOp | null {
    const texture = pixelSession.texture;
    if (!texture) return null;
    const p = cmd.params as Record<string, never>;
    const state = selectDocState(useApp.getState());
    const selection = p.selection as SelectionShape[] | undefined;
    const mirror = p.mirror ? pixelMirror(state, texture, p.mirror, p.frame) : undefined;
    const paint = { color: p.color, opacity: p.opacity, blend: p.blend, lockAlpha: p.lockAlpha, erase: p.erase } as PixelPaint;
    switch (cmd.id) {
      case 'paint.pixel_stroke':
        return { op: 'stroke', points: p.points, breaks: p.breaks, brush: { size: p.size, shape: p.shape }, pixelPerfect: p.pixelPerfect, paint, mirror, selection };
      case 'paint.copy_brush':
        return { op: 'copy_brush', mode: p.mode, points: p.points, breaks: p.breaks, brush: { size: p.size, shape: p.shape }, offset: p.offset, source: p.source, paint, selection };
      case 'paint.shape':
        return { op: 'shape', shape: p.shape, from: p.from, to: p.to, filled: p.filled, lineWidth: p.lineWidth, paint, mirror, selection };
      case 'paint.gradient':
        return { op: 'gradient', from: p.from, to: p.to, colors: p.colors, paint, selection };
      case 'paint.move_pixels':
        return { op: 'move', selection: p.selection, dx: p.dx, dy: p.dy, copy: p.copy, within: p.within };
      default:
        return null;
    }
  }

  private async fill(p: PixelPointer, at: Px): Promise<void> {
    const ui = usePixel.getState();
    const selection = toolSelection(ui);
    const mirror = mirrorParam(ui);
    const texture = pixelSession.texture;
    if (!texture) return;
    const frame = this.frame();
    const located =
      p.face && (ui.fillMode === 'face' || ui.fillMode === 'element')
        ? { elementId: p.face.elementId, ...(ui.fillMode === 'face' ? { face: p.face.face } : {}) }
        : { x: at[0], y: at[1] };
    await pixelSession.commit('paint.pixel_fill', {
      mode: ui.fillMode,
      ...located,
      tolerance: ui.tolerance,
      ...paintOf(ui, ui.eraseMode),
      ...(mirror ? { mirror } : {}),
      ...(texture.animation ? { frame } : {}),
      ...(selection ? { selection } : {}),
    });
  }

  // ---------------------------------------------------------------- selection

  private applySelection(shape: SelectionShape, mode: SelectMode, base: PixelSelection | null): void {
    const layer = pixelSession.layerPixels;
    const texture = pixelSession.texture;
    if (!layer || !texture) return;
    const { width, height } = texture;
    const shapes: SelectionShape[] = [];
    const prior = base && base.textureId === texture.id && base.width === width && base.height === height ? maskToShape(base.mask, width, height) : null;
    if (mode !== 'replace' && prior) shapes.push(prior);
    shapes.push({ ...shape, mode: mode === 'replace' || !prior ? 'replace' : mode } as SelectionShape);
    const mask = selectionMask(layer, width, height, shapes);
    const any = mask.some((v) => v !== 0);
    usePixel.setState({ selection: any ? { textureId: texture.id, width, height, mask } : null });
  }

  private updateSelection(): void {
    const drag = this.drag;
    if (drag?.kind !== 'select') return;
    const kind = usePixel.getState().selectKind;
    const rect = rectBetween(drag.from, drag.to);
    const shape: SelectionShape =
      kind === 'lasso'
        ? drag.points.length >= 3
          ? { shape: 'lasso', points: drag.points.map(([x, y]) => [x + 0.5, y + 0.5] as const) }
          : { shape: 'rect', ...rect }
        : { shape: kind === 'ellipse' ? 'ellipse' : 'rect', ...rect };
    this.applySelection(shape, drag.mode, drag.base);
  }

  /** After a move the selection follows the pixels; what was outside `within` did not move and stays. */
  private shiftSelection(dx: number, dy: number, within?: PixelRect): void {
    const sel = usePixel.getState().selection;
    if (!sel) return;
    selectionChoice++;
    const mask = new Uint8Array(sel.mask.length);
    const inside = (x: number, y: number) => !within || (x >= within.x && x < within.x + within.width && y >= within.y && y < within.y + within.height);
    for (let y = 0; y < sel.height; y++) {
      for (let x = 0; x < sel.width; x++) {
        if (!sel.mask[y * sel.width + x]) continue;
        if (!inside(x, y)) {
          mask[y * sel.width + x] = 1;
          continue;
        }
        const tx = x + dx;
        const ty = y + dy;
        if (tx >= 0 && tx < sel.width && ty >= 0 && ty < sel.height && inside(tx, ty)) mask[ty * sel.width + tx] = 1;
      }
    }
    usePixel.setState({ selection: mask.some((v) => v) ? { ...sel, mask } : null });
  }

  /** Ctrl+click with the copy brush: where it copies from. */
  private setCopySource(at: Px): void {
    const ui = usePixel.getState();
    const sel = selectionParam(ui)?.[0];
    const half = Math.floor((ui.size - 1) / 2);
    const rect: PixelRect =
      sel && sel.shape === 'mask' ? { x: sel.x, y: sel.y, width: sel.width, height: sel.height } : { x: at[0] - half, y: at[1] - half, width: ui.size, height: ui.size };
    usePixel.setState({ copySource: { at, rect } });
  }
}

export const pixelTools = new PixelToolController();

/** Selects everything / nothing (Ctrl+A, Ctrl+D). */
export function selectAll(): void {
  const texture = pixelSession.texture;
  if (!texture) return;
  selectionChoice++;
  usePixel.setState({ selection: { textureId: texture.id, width: texture.width, height: texture.height, mask: new Uint8Array(texture.width * texture.height).fill(1) } });
}

export function selectNone(): void {
  selectionChoice++;
  usePixel.setState({ selection: null });
}

/** The pixel rectangle of the shown frame of the texture (the whole texture when it is not animated). */
export function frameRect(texture: Texture | null | undefined = pixelSession.texture): PixelRect | null {
  if (!texture) return null;
  const h = frameHeight(texture);
  return { x: 0, y: shownFrame(texture) * h, width: texture.width, height: h };
}
