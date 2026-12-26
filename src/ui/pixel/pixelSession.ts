import { isMinecraft } from '../../core/formats';
import { execute, selectDocState, useApp } from '../../app/store';
import type { PixelOp } from '../../core/pixelOps';
import type { Texture } from '../../core/types';
import { imaging } from '../../imaging';
import { compositeLayers, type LayerPixels, type Rect } from '../../imaging/pixels';
import { applyPixelOp } from '../../imaging/pixelArt';
import { notifyError } from '../toast';
import { currentPixelTexture, pixelLayer, usePixel } from './pixelStore';

/** Decoded pixels of one PNG through the imaging service's cache (shared: read only). */
async function decodePng(data: string, width: number, height: number): Promise<Uint8ClampedArray> {
  const probe = { id: '', name: '', mimeType: 'image/png', data, width, height } as Texture;
  return (await imaging.pixels(probe)).pixels;
}

interface Loaded {
  /** The document it was loaded from: texture ids repeat across documents. */
  docId: string;
  texture: Texture;
  /** Layer edits go to; null = the texture's own image. */
  layerId: string | null;
  stack: LayerPixels[];
  /** Index of the edited layer in stack. */
  index: number;
}

/** What is shown as a preview: an op, or how to make it, asked only when it is drawn. */
export type Preview = PixelOp | (() => PixelOp | null);

/** A commit under way, or done and not yet part of the loaded pixels. */
interface Pending {
  /** What it does to the layer; null where only the command knows (a fill). */
  readonly op: PixelOp | null;
}

/** The layer with `op` applied and where that changed it; an op that cannot be applied is reported and left out. */
function applied(pixels: Uint8ClampedArray, width: number, height: number, op: PixelOp): { pixels: Uint8ClampedArray; changed: Rect | null } {
  try {
    return applyPixelOp(pixels, width, height, op);
  } catch (error) {
    notifyError(error);
    return { pixels, changed: null };
  }
}

/** The smallest rectangle around both. */
function union(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/** Runs before the next displayed frame (without a display: soon). */
function nextFrame(run: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

/**
 * The pixels of the texture being pixel-painted, as the 2D editor and the 3D view show them: the document
 * texture's composite, or a live preview of the tool in use (computed with the same pure code the paint
 * commands run, so the committed texture looks exactly like its preview). Changes go through commands.
 *
 * Shown is: the loaded layer, the commits under way on top of it, and on top of those the preview. So the next
 * stroke can start before the last one is in the document. The preview is computed at most once per displayed
 * frame, or when the pixels are read before that, and composited only where it changed.
 */
class PixelSession {
  /** The texture shown, or null while there is none. */
  texture: Texture | null = null;
  private composite: Uint8ClampedArray<ArrayBuffer> | null = null;
  width = 0;
  height = 0;
  /** Increments with every change of `pixels` (buffer or contents). */
  version = 0;
  /** True when the composite has to be made anew, not only where the preview was and is. */
  private outdated = true;
  /** Where the composite holds more than the loaded pixels and the pending commits. */
  private drawn: Rect | null = null;
  /** The preview changed and is not composited yet; `unannounced`: listeners were not told either. */
  private dirty = false;
  private unannounced = false;
  private scheduled = false;
  private loaded: Loaded | null = null;
  /** The load under way; its result counts only while it is still this one. `holds`: the commits it contains. */
  private loading: { docId: string; texture: Texture; layerId: string | null; holds: Set<Pending> } | null = null;
  private committing = 0;
  private pending: Pending[] = [];
  /** The layer with the pending ops applied, kept so that previews do not apply them again; null = not computed. */
  private base: Uint8ClampedArray | null = null;
  private preview: Preview | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly reloadListeners = new Set<() => void>();

  constructor() {
    useApp.subscribe(() => this.sync());
    usePixel.subscribe((s, p) => {
      if (s.textureId !== p.textureId || s.activeLayer !== p.activeLayer) this.sync();
    });
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Told when the pixels were loaded anew, which drops the preview. Who holds one shows it again. */
  onReload(listener: () => void): () => void {
    this.reloadListeners.add(listener);
    return () => this.reloadListeners.delete(listener);
  }

  /** The composite: RGBA, not premultiplied, row 0 = top. Never write to it; it is updated in place. */
  get pixels(): Uint8ClampedArray | null {
    if (this.dirty) this.draw();
    return this.composite;
  }

  private announce(): void {
    this.unannounced = false;
    for (const listener of this.listeners) listener();
  }

  /** The layer's pixels (or the image of a texture without layers) with the pending commits, for tools that read them. */
  get layerPixels(): Uint8ClampedArray | null {
    const loaded = this.loaded;
    if (!loaded) return null;
    const { width, height } = loaded.texture;
    return (this.base ??= this.pending.reduce((pixels, { op }) => (op ? applied(pixels, width, height, op).pixels : pixels), loaded.stack[loaded.index].pixels));
  }

  /** Resolves once layerPixels holds what every pending commit does, the ones without an op too. */
  known(): Promise<void> | null {
    const unknown = () => this.pending.some((p) => !p.op);
    if (!unknown()) return null;
    return new Promise((resolve) => {
      const off = this.onChange(() => {
        if (unknown()) return;
        off();
        resolve();
      });
    });
  }

  get layerId(): string | null {
    return this.loaded?.layerId ?? null;
  }

  /** True while what is loaded is what is chosen to be painted (false e.g. while another layer is still decoding). */
  get onTarget(): boolean {
    const texture = currentPixelTexture();
    return !!texture && this.loaded?.docId === useApp.getState().activeDocId && this.loaded.texture.id === texture.id && this.loaded.layerId === (pixelLayer(texture)?.id ?? null);
  }

  /** True while a commit is not yet part of the loaded pixels. */
  get uncommitted(): boolean {
    return this.pending.length > 0;
  }

  /** True while a preview is shown. */
  get previewing(): boolean {
    return this.preview !== null;
  }

  /** True while a preview is shown or a commit is not yet part of the loaded pixels. */
  get busy(): boolean {
    return this.preview !== null || this.committing > 0 || this.pending.length > 0;
  }

  /** Follows the document: loads the target texture when it (or its layers) changed. */
  sync(): void {
    if (this.committing > 0) return;
    const app = useApp.getState();
    const minecraft = isMinecraft(selectDocState(app));
    const texture = app.workspace === 'paint' && minecraft ? currentPixelTexture() : undefined;
    if (!texture) {
      this.loading = null;
      this.pending = [];
      this.base = null;
      if (this.texture) {
        this.texture = null;
        this.loaded = null;
        this.preview = null;
        this.composite = null;
        this.dirty = false;
        this.version++;
        this.announce();
      }
      return;
    }
    const docId = app.activeDocId;
    const layerId = pixelLayer(texture)?.id ?? null;
    // Nothing is committing here, so the document holds what every pending commit did.
    const holds = new Set(this.pending);
    if (this.loaded?.texture === texture && this.loaded.layerId === layerId) {
      this.loading = null;
      this.loaded = { ...this.loaded, docId };
      // Commits that changed nothing (or were undone) leave the texture as loaded: no load will come for them.
      if (holds.size) {
        this.pending = [];
        this.base = null;
        this.outdated = true;
        this.render();
      }
      return;
    }
    if (this.loading?.texture === texture && this.loading.layerId === layerId) {
      this.loading.docId = docId;
      this.loading.holds = holds;
      return;
    }
    const request = { docId, texture, layerId, holds };
    this.loading = request;
    this.load(texture, layerId).then(
      (loaded) => {
        if (this.loading !== request) return;
        this.loading = null;
        const previous = this.loaded;
        const same = previous?.docId === request.docId && previous.texture.id === texture.id && previous.layerId === layerId;
        // A stroke being drawn on the same image stays; what belongs to another one is dropped.
        this.pending = same ? this.pending.filter((p) => !request.holds.has(p)) : [];
        if (!same) this.preview = null;
        this.loaded = { ...loaded, docId: request.docId };
        this.base = null;
        this.outdated = true;
        this.texture = texture;
        this.width = texture.width;
        this.height = texture.height;
        this.render();
        for (const listener of this.reloadListeners) listener();
      },
      (error) => {
        if (this.loading === request) this.loading = null;
        notifyError(error);
      },
    );
  }

  private async load(texture: Texture, layerId: string | null): Promise<Omit<Loaded, 'docId'>> {
    const { width, height } = texture;
    if (!texture.layers?.length) {
      const pixels = (await imaging.pixels(texture)).pixels;
      return { texture, layerId: null, stack: [{ pixels, visible: true, opacity: 1, blend: 'normal' }], index: 0 };
    }
    const stack = await Promise.all(
      texture.layers.map(async (layer) => ({
        pixels: layer.visible || layer.id === layerId ? await decodePng(layer.data, width, height) : new Uint8ClampedArray(0),
        visible: layer.visible,
        opacity: layer.opacity,
        blend: layer.blend,
      })),
    );
    return { texture, layerId, stack, index: texture.layers.findIndex((l) => l.id === layerId) };
  }

  /** The composite colour at a pixel: [r, g, b, a], or null outside / before loading. */
  sample(x: number, y: number): [number, number, number, number] | null {
    const { pixels, width, height } = this;
    if (!pixels || x < 0 || y < 0 || x >= width || y >= height) return null;
    const i = (Math.floor(y) * width + Math.floor(x)) * 4;
    return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
  }

  /** Shows what `preview` would do on top of the pending commits (null: without a preview, at once). */
  show(preview: Preview | null): void {
    if (!this.loaded) return;
    this.preview = preview;
    if (!preview) return this.render();
    this.dirty = this.unannounced = true;
    if (this.scheduled) return;
    this.scheduled = true;
    nextFrame(() => {
      this.scheduled = false;
      if (!this.unannounced) return;
      if (this.dirty) this.draw();
      this.announce();
    });
  }

  /** Forgets the preview without drawing: its owner commits it right after. */
  release(): void {
    this.preview = null;
    this.dirty = this.unannounced = false;
  }

  /** Composites what is to be shown, without telling anyone. */
  private draw(): void {
    this.dirty = false;
    const loaded = this.loaded;
    if (!loaded) return;
    const { width, height } = loaded.texture;
    const base = this.layerPixels!;
    const op = this.previewOp();
    const edit = op ? applied(base, width, height, op) : { pixels: base, changed: null };
    const stack = loaded.stack.map((entry, i) => (i === loaded.index ? { ...entry, pixels: edit.pixels } : entry));
    // The previous preview's area has to be restored too.
    const area = union(this.drawn, edit.changed);
    if (this.outdated || !this.composite) this.composite = compositeLayers(width, height, stack);
    else if (area) compositeLayers(width, height, stack, this.composite, area);
    this.outdated = false;
    this.drawn = edit.changed;
    this.version++;
  }

  private previewOp(): PixelOp | null {
    if (typeof this.preview !== 'function') return this.preview;
    try {
      return this.preview();
    } catch (error) {
      notifyError(error);
      return null;
    }
  }

  private render(): void {
    this.draw();
    this.announce();
  }

  /**
   * Runs the command for what `op` does (null: a command without a preview). The op stays on screen until
   * the document holds the result, or the command failed. Commands run one after the other, on the document
   * that was painted on even if another tab is chosen meanwhile.
   */
  async commit(id: string, params: Record<string, unknown>, op: PixelOp | null = null): Promise<void> {
    const loaded = this.loaded;
    if (!loaded) return;
    const entry: Pending = { op };
    const base = this.layerPixels!;
    this.pending.push(entry);
    if (op) {
      const edit = applied(base, loaded.texture.width, loaded.texture.height, op);
      this.base = edit.pixels;
      this.drawn = union(this.drawn, edit.changed);
    }
    this.committing++;
    this.render();
    let failed = false;
    try {
      await execute(id, { textureId: loaded.texture.id, ...(loaded.layerId ? { layerId: loaded.layerId } : {}), ...params }, { documentId: loaded.docId });
    } catch (error) {
      failed = true;
      this.pending = this.pending.filter((p) => p !== entry);
      this.base = null;
      this.outdated = true;
      notifyError(error);
    } finally {
      this.committing--;
      if (failed) this.render();
      // The edited texture is a new object: sync loads it (the service has its pixels cached).
      if (this.committing === 0) this.sync();
    }
  }
}

export const pixelSession = new PixelSession();
