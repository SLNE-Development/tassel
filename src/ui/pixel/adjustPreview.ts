import { useApp } from '../../app/store';
import { frameCount } from '../../core/minecraft/paintRegions';
import type { Adjustment, SelectionShape } from '../../core/pixelOps';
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
export function dialogScope(): { selected: boolean; shapes: SelectionShape[] | undefined; widens: boolean } {
  const texture = currentPixelTexture();
  const selected = selectionParam(usePixel.getState(), texture) !== undefined;
  return {
    selected,
    shapes: adjustSelection(usePixel.getState(), texture),
    /** Whether "all frames" would add anything. */
    widens: !selected && !!texture?.animation && frameCount(texture) > 1,
  };
}

export interface AdjustPreview {
  /** Previews the adjustment with the values of the dialog. */
  show(adjust: Adjustment): void;
  /** Changes what is worked on (undefined: everything) and previews again. */
  limit(selection: SelectionShape[] | undefined): void;
  /** Commits what is previewed, once its pixels are loaded. */
  commit(): Promise<void>;
  /** Takes the preview away, unless it was committed. */
  close(): void;
}

/**
 * The preview of an image adjustment dialog on the painted layer. It is made again when the session reloads
 * its pixels; `gone` is called once there is nothing left to do: after a commit, or when another image is
 * the one painted on.
 */
export function openAdjustPreview(selection: SelectionShape[] | undefined, gone: () => void): AdjustPreview {
  const target = wanted();
  let adjust: Adjustment | null = null;
  let open = true;
  let wake: (() => void) | null = null;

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
    if (wanted() !== target) end();
  };
  const offs = [
    useApp.subscribe(check),
    usePixel.subscribe(check),
    pixelSession.onReload(() => {
      check();
      if (open) preview();
    }),
  ];

  return {
    show(next) {
      if (!open) return;
      adjust = next;
      preview();
    },
    limit(next) {
      if (!open) return;
      selection = next;
      preview();
    },
    async commit() {
      if (!open) return;
      if (!adjust || wanted() !== target) return end();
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
  const selection = adjustSelection(usePixel.getState(), pixelSession.texture);
  return runPixel(() => pixelSession.commit('paint.adjust', { adjust, selection }, { op: 'adjust', adjust, selection }));
}
