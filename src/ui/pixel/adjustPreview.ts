import { useApp } from '../../app/store';
import { frameCount } from '../../core/minecraft/paintRegions';
import type { Adjustment, SelectionShape } from '../../core/pixelOps';
import { getT } from '../../i18n';
import { notifyInfo } from '../toast';
import { runPixel } from './pixelActions';
import { pixelSession } from './pixelSession';
import { currentPixelTexture, pixelLayer, usePixel } from './pixelStore';
import { adjustSelection, selectionParam } from './pixelTools';

/** The image an adjustment is for. The size counts too: a selection only fits the size it was made on. */
function wanted(): string {
  const texture = currentPixelTexture();
  return JSON.stringify([useApp.getState().activeDocId, texture?.id, pixelLayer(texture)?.id, texture?.width, texture?.height]);
}

/** What a dialog opened now works on (of the chosen texture, which may still be loading). */
export function dialogScope(): { selected: boolean; shapes: SelectionShape[] | undefined; all: SelectionShape[] | undefined; framed: boolean; widens: boolean } {
  const texture = currentPixelTexture();
  const all = selectionParam(usePixel.getState(), texture);
  return {
    selected: all !== undefined,
    shapes: adjustSelection(usePixel.getState(), texture),
    /** What "all frames" works on: the selection as it is, or everything. */
    all,
    /** Whether the shapes are limited to one frame of the animation. */
    framed: !!texture?.animation,
    /** Whether "all frames" would add anything. */
    widens: !!texture?.animation && frameCount(texture) > 1,
  };
}

export interface AdjustPreview {
  /** Previews the adjustment with the values of the dialog. */
  show(adjust: Adjustment): void;
  /** Changes what is worked on (undefined: everything), `framed` if that is one frame, and previews again. */
  limit(selection: SelectionShape[] | undefined, framed: boolean): void;
  /** Commits what is previewed, once its pixels are loaded. */
  commit(): Promise<void>;
  /** Takes the preview away, unless it was committed. */
  close(): void;
}

/**
 * The preview of an image adjustment dialog on the painted layer. It is made again when the session reloads
 * its pixels; `gone` is called once there is nothing left to do: after a commit, or when another image is
 * the one painted on. `framed`: the selection is limited to a frame, which is only a place in the strip, so the
 * image or animation changing from outside (reordered frames) makes it another image too.
 */
export function openAdjustPreview(selection: SelectionShape[] | undefined, gone: () => void, framed = false): AdjustPreview {
  // The frame under the preview stays, as while it is painted on.
  usePixel.setState({ playing: false });
  const target = wanted();
  // What the user picks (document, texture, layer), not what that resolves to: a texture removed from outside is no choice.
  const pickedTexture = () => {
    const { textureId, activeLayer } = usePixel.getState();
    const { activeDocId, docs } = useApp.getState();
    return JSON.stringify([activeDocId, textureId, textureId ? null : docs[activeDocId]?.state.activeId, activeLayer[openedTexture ?? '']]);
  };
  const openedTexture = currentPixelTexture()?.id;
  const picked = pickedTexture();
  const still = !currentPixelTexture()?.animation;
  let limited = framed;
  let adjust: Adjustment | null = null;
  let open = true;
  let wake: (() => void) | null = null;

  const content = () => {
    const texture = currentPixelTexture();
    return [texture?.data, texture?.animation, pixelLayer(texture)?.data];
  };
  /** The content the frame was chosen in: taken once the user's own last strokes are part of it. */
  let chosen: ReturnType<typeof content> | null = null;
  const moved = () => {
    if (!framed) return false;
    if (!chosen) {
      if (!pixelSession.uncommitted) chosen = content();
      return false;
    }
    // Widened to all frames, there is no place to lose.
    return limited && content().some((part, i) => part !== chosen![i]);
  };
  // A still texture that became animated: nothing here says which frame was meant.
  const stale = () => wanted() !== target || (still && !!currentPixelTexture()?.animation) || moved();

  const preview = () => {
    if (adjust && pixelSession.onTarget) pixelSession.show({ op: 'adjust', adjust, selection });
  };
  const stop = () => {
    open = false;
    offs.forEach((off) => off());
    wake?.();
  };
  /** Resolves when the image the dialog is for is loaded, or the dialog is over. */
  const loaded = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        off();
        wake = null;
        resolve();
      };
      const off = pixelSession.onChange(() => pixelSession.onTarget && done());
      wake = done;
    });
  const close = () => {
    if (!open) return;
    stop();
    pixelSession.show(null);
  };
  const end = () => {
    close();
    gone();
  };
  const check = () => {
    if (!open || !stale()) return;
    // Another texture or document is the user's own choice; the same one changing is not, and gets a word.
    if (pickedTexture() === picked) notifyInfo(getT().pixel.panel.adjustClosed, getT().pixel.panel.adjustClosedHint);
    end();
  };
  const offs = [
    useApp.subscribe(check),
    usePixel.subscribe(check),
    pixelSession.onChange(check),
    pixelSession.onReload(() => {
      check();
      if (open) preview();
    }),
  ];

  check();

  return {
    show(next) {
      if (!open) return;
      adjust = next;
      preview();
    },
    limit(next, nextFramed) {
      if (!open) return;
      selection = next;
      limited = nextFramed;
      check();
      if (open) preview();
    },
    async commit() {
      if (!open) return;
      if (!adjust || stale()) return end();
      if (!pixelSession.onTarget) await loaded();
      // Cancelled, or another image was chosen, while waiting.
      if (!open) return;
      stop();
      pixelSession.release();
      try {
        await pixelSession.commit('paint.adjust', { adjust, selection }, { op: 'adjust', adjust, selection });
      } finally {
        gone();
      }
    },
    close,
  };
}

/** Commits an adjustment that has no dialog (it has no parameters). */
export function commitAdjust(adjust: Adjustment): Promise<void> {
  // While another texture or layer is still loading, the one shown is not the one meant.
  if (!pixelSession.onTarget) return Promise.resolve();
  usePixel.setState({ playing: false });
  // The session's texture can still be the one before frames were added.
  const selection = adjustSelection(usePixel.getState(), currentPixelTexture());
  return runPixel(() => pixelSession.commit('paint.adjust', { adjust, selection }, { op: 'adjust', adjust, selection }));
}
