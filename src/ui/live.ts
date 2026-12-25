import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { executeExclusive, useApp } from '../app/store';
import type { DocState } from '../core/types';
import type { Dictionary } from '../i18n';
import { notifyError } from './toast';

type Params = Record<string, unknown>;

/**
 * One undoable change that can be re-run with other parameters: every re-run first undoes its
 * own previous run, so however often it is applied, the document ends up with one undo step.
 * It only ever undoes its own change: once anything else has touched the document, the next
 * `apply` is simply a new change.
 */
export class LiveEdit {
  /** Parameters of the last run that succeeded. */
  params: Params = {};
  /** True between the undo and the re-run, when the document is not what this edit left behind. */
  busy = false;
  /** Whether the last run changed the document (and so left an undo step). */
  applied = false;
  /** The document this edit works on: the one shown when it began (for a drag, when the drag began). */
  private readonly docId = useApp.getState().activeDocId;
  private state: DocState | null = null;
  private pending: { id: string; params: Params; onlyReplace: boolean } | null = null;
  private draining: Promise<void> | null = null;

  /** True while this edit's document is still the one shown. */
  onTarget(): boolean {
    return useApp.getState().activeDocId === this.docId;
  }

  /** True while the shown document is exactly what this edit's last run left behind. */
  intact(): boolean {
    return this.onTarget() && this.untouched();
  }

  private untouched(): boolean {
    return useApp.getState().docs[this.docId]?.state === this.state;
  }

  /**
   * Runs the command, replacing this edit's previous run. Rejects if the command fails.
   * With `onlyReplace` it does nothing once something else has changed the document.
   */
  async run(id: string, params: Params, onlyReplace = false): Promise<void> {
    // One queue entry: whether the document is still what our last run left is decided when it
    // starts, so a command queued before us cannot slip in between the check and the undo.
    await executeExclusive(async (exec) => {
      this.busy = true;
      try {
        const options = { documentId: this.docId };
        const before = useApp.getState().docs[this.docId];
        // The document was closed meanwhile: there is nothing left to change.
        if (!before || (onlyReplace && !this.untouched())) return;
        // Undo only what is ours: the last run changed the document and nothing else has since.
        const replace = this.applied && this.untouched();
        if (replace) await exec('history.undo', undefined, options);
        const base = useApp.getState().docs[this.docId].state;
        try {
          await exec(id, params, options);
        } catch (error) {
          // Put our previous run back; it stays the one this edit owns.
          if (replace) {
            await exec('history.redo', undefined, options);
            this.state = useApp.getState().docs[this.docId]?.state ?? null;
          }
          throw error;
        }
        this.state = useApp.getState().docs[this.docId]?.state ?? null;
        this.applied = this.state !== null && this.state !== base;
        this.params = params;
      } finally {
        this.busy = false;
      }
    });
  }

  /**
   * Like `run`, for streams of changes (scrubbing): calls that arrive while one is running are
   * collapsed to the latest. Errors go to a toast. Resolves when everything queued has run.
   */
  apply(id: string, params: Params, onlyReplace = false): Promise<void> {
    // After a tab switch the values come from the panels of another document: they are not for ours.
    // Steps queued before the switch still run, on our document.
    if (!this.onTarget()) return this.draining ?? Promise.resolve();
    this.pending = { id, params, onlyReplace };
    this.draining ??= this.drain().finally(() => (this.draining = null));
    return this.draining;
  }

  private async drain(): Promise<void> {
    while (this.pending) {
      const { id, params, onlyReplace } = this.pending;
      this.pending = null;
      await this.run(id, params, onlyReplace).catch(notifyError);
    }
  }
}

/** Holds the `LiveEdit` of the drag in progress. */
export function useDragEdit(): { current: LiveEdit | null } {
  const edit = useRef<LiveEdit | null>(null);
  useEffect(() => {
    // A drag whose control vanished with a tab switch never reports its end; the next press starts anew.
    const drop = () => {
      if (edit.current && !edit.current.onTarget()) edit.current = null;
    };
    window.addEventListener('pointerdown', drop, true);
    return () => window.removeEventListener('pointerdown', drop, true);
  }, []);
  return edit;
}

/**
 * For scrub fields: `scrub` previews every value of one drag through a command, `end` closes the
 * drag. Whatever happened in between is one undo step.
 */
export function useLiveEdit(): { scrub(id: string, params: Params): void; end(): void } {
  const edit = useDragEdit();
  return {
    scrub: (id, params) => void (edit.current ??= new LiveEdit()).apply(id, params),
    end: () => {
      edit.current = null;
    },
  };
}

// --- "Letzte Aktion" -------------------------------------------------------------------------

export interface LastOp {
  commandId: string;
  /** Overrides the command's title in the panel, e.g. the primitive's name. */
  title?: (t: Dictionary) => string;
  params: Params;
}

/** The operation whose parameters the "Letzte Aktion" panel shows, or null. */
export const useLastOp = create<{ op: LastOp | null }>(() => ({ op: null }));

let lastEdit: LiveEdit | null = null;

function forget(): void {
  lastEdit = null;
  if (useLastOp.getState().op) useLastOp.setState({ op: null });
}

// The panel may only ever redo its own operation: drop it as soon as anything else changes the document.
useApp.subscribe(() => {
  if (lastEdit && !lastEdit.busy && !lastEdit.intact()) forget();
});

/** Runs an operation and offers its parameters in the "Letzte Aktion" panel. Rejects if it fails. */
export async function runOp(commandId: string, params: Params = {}, title?: (t: Dictionary) => string): Promise<void> {
  forget();
  const edit = new LiveEdit();
  await edit.run(commandId, params);
  // Offered even if nothing changed: another value (a larger merge distance, say) may well do something.
  lastEdit = edit;
  useLastOp.setState({ op: { commandId, title, params } });
}

/** Re-runs the last operation with other parameters. Still one undo step. */
export function tweakOp(params: Params): void {
  const edit = lastEdit;
  const op = useLastOp.getState().op;
  if (!edit || !op) return;
  useLastOp.setState({ op: { ...op, params } });
  void edit.apply(op.commandId, params, true).then(() => {
    // A failed run leaves the previous one in place; show its values again.
    const current = useLastOp.getState().op;
    if (lastEdit === edit && current && current.params !== edit.params) useLastOp.setState({ op: { ...current, params: edit.params } });
  });
}
