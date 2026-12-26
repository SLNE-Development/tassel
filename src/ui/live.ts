import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { getJob, useJobs } from '../app/jobs';
import { executeExclusive, useApp } from '../app/store';
import type { Job } from '../core/jobs';
import type { DocState } from '../core/types';
import type { Dictionary } from '../i18n';
import { notifyError } from './toast';

type Params = Record<string, unknown>;

/** The document that was shown when the pointer went down, while it is still down; a drag belongs to it. */
let pressedDoc: string | null = null;
/**
 * The document that was shown when a colour picker opened. The page sees no pressed pointer while the native
 * picker is dragged, so the picker holds its document itself, until it reports its end or the page is used again.
 */
let pickerDoc: string | null = null;

export const pointerIsDown = (): boolean => pressedDoc !== null;

const isColorInput = (e: Event) => (e.target as Partial<HTMLInputElement> | null)?.type === 'color';

if (typeof window !== 'undefined') {
  const release = () => (pressedDoc = null);
  const closePicker = () => (pickerDoc = null);
  window.addEventListener('pointerdown', () => (pressedDoc = useApp.getState().activeDocId), true);
  // Closing a picker without a change fires no event: the next press or key ends it as well.
  window.addEventListener('pointerdown', closePicker, true);
  window.addEventListener('keydown', closePicker, true);
  window.addEventListener('click', (e) => isColorInput(e) && (pickerDoc = useApp.getState().activeDocId), true);
  // Not in the capture phase: React hands out the last value first.
  window.addEventListener('change', (e) => isColorInput(e) && closePicker());
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  // A release the page never saw (a native picker took it).
  window.addEventListener('pointermove', (e) => (e as PointerEvent).buttons === 0 && release(), true);
}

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
  /** The job the last run started (the command returned `{ jobId }`), or null. It has changed nothing yet. */
  jobId: string | null = null;
  /** The document this edit works on. */
  private readonly docId: string;
  private state: DocState | null = null;
  private pending: { id: string; params: Params; onlyReplace: boolean } | null = null;
  private draining: Promise<void> | null = null;

  /** By default the document shown now; for a drag, the one it began in. */
  constructor(docId: string = useApp.getState().activeDocId) {
    this.docId = docId;
  }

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
        let result: unknown;
        try {
          result = await exec(id, params, options);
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
        const jobId = (result as { jobId?: unknown } | null | undefined)?.jobId;
        this.jobId = typeof jobId === 'string' ? jobId : null;
      } finally {
        this.busy = false;
      }
    });
  }

  /**
   * For a run that started a job: takes the document as it is now as what this edit left behind, if the job has put its result in
   * as the one undo step on top of what the run left and nothing else has happened since. Then the edit can replace it.
   */
  adoptJobResult(): boolean {
    const doc = useApp.getState().docs[this.docId];
    // The state the run left is the newest undo entry (the history may be full, so its length says nothing).
    if (!doc || this.state === null || doc.past[doc.past.length - 1] !== this.state || doc.state === this.state) return false;
    this.state = doc.state;
    this.applied = true;
    this.jobId = null;
    return true;
  }

  /**
   * Takes this edit's change back: drops runs that wait, lets the one that runs finish and queued commands run, then
   * undoes the last run, but only if it changed the document and nothing else has since. Afterwards the edit owns
   * nothing, so a later run is a new change.
   */
  async revert(): Promise<void> {
    this.pending = null;
    await this.draining?.catch(() => {});
    await executeExclusive(async (exec) => {
      if (!(this.applied && this.untouched())) return;
      this.busy = true;
      try {
        await exec('history.undo', undefined, { documentId: this.docId });
        this.state = useApp.getState().docs[this.docId]?.state ?? null;
        this.applied = false;
      } finally {
        this.busy = false;
      }
    });
  }

  /**
   * Like `run`, for streams of changes (scrubbing): calls that arrive while one is running are
   * collapsed to the latest. Errors go to a toast. Resolves when everything queued has run.
   * Nothing runs before `after` has resolved (the drag before this one).
   */
  apply(id: string, params: Params, onlyReplace = false, after?: Promise<void>): Promise<void> {
    // After a tab switch the values come from the panels of another document: they are not for ours.
    // Steps queued before the switch still run, on our document.
    if (!this.onTarget()) return this.draining ?? Promise.resolve();
    this.pending = { id, params, onlyReplace };
    this.draining ??= this.drain(after).finally(() => (this.draining = null));
    return this.draining;
  }

  private async drain(after?: Promise<void>): Promise<void> {
    if (after) await after;
    while (this.pending) {
      const { id, params, onlyReplace } = this.pending;
      this.pending = null;
      await this.run(id, params, onlyReplace).catch(notifyError);
    }
  }
}

/**
 * Holds the `LiveEdit` of the drag in progress. Every press and release settles it, so an edit whose control
 * vanished (a tab switch unmounts it) is never carried into the next drag or key step. Opening a colour picker
 * settles it too: by keyboard that is a click without a press.
 */
export function useDragEdit(): { current: LiveEdit | null } {
  const edit = useRef<LiveEdit | null>(null);
  useEffect(() => {
    // What is already queued still runs; only the next change starts anew.
    const settle = () => {
      edit.current = null;
    };
    const events = ['pointerdown', 'pointerup', 'pointercancel'];
    events.forEach((type) => window.addEventListener(type, settle, true));
    const opened = (e: Event) => isColorInput(e) && settle();
    window.addEventListener('click', opened, true);
    return () => {
      window.removeEventListener('click', opened, true);
      events.forEach((type) => window.removeEventListener(type, settle, true));
      settle();
    };
  }, []);
  return edit;
}

/** The edit for the next value of a control: the running one, or a new one on the dragged document. */
export function dragEdit(edit: { current: LiveEdit | null }): LiveEdit {
  const held = pressedDoc ?? pickerDoc;
  // Nothing holds the old edit (a key step whose end never came): the value is the shown document's.
  if (held === null && edit.current && !edit.current.onTarget()) edit.current = null;
  return (edit.current ??= new LiveEdit(held ?? undefined));
}

/**
 * For scrub fields: `scrub` previews every value of one drag through a command, `end` closes the
 * drag. Whatever happened in between is one undo step.
 */
export function useLiveEdit(): { scrub(id: string, params: Params): void; end(): void } {
  const edit = useDragEdit();
  return {
    scrub: (id, params) => void dragEdit(edit).apply(id, params),
    end: () => {
      edit.current = null;
    },
  };
}

/**
 * Live changes of a layer value through `paint.update_layer`, one undo step per drag. The command
 * re-encodes the texture, so it is still running when the next drag (or key press) starts: that one
 * waits for it instead of running into it.
 */
export function useLayerLive(): { scrub(params: Record<string, unknown>): Promise<void>; end(): void } {
  const edit = useDragEdit();
  const order = useRef<{ edit: LiveEdit | null; last: Promise<void>; previous?: Promise<void> }>({ edit: null, last: Promise.resolve() });
  return {
    scrub(params) {
      const o = order.current;
      const current = dragEdit(edit);
      if (current !== o.edit) {
        o.edit = current;
        o.previous = o.last;
      }
      o.last = current.apply('paint.update_layer', params, false, o.previous);
      return o.last;
    },
    end() {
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
/** An operation whose command started a job: it is offered in the panel once the job has put its result in. */
let jobEdit: LiveEdit | null = null;

function forget(): void {
  lastEdit = null;
  jobEdit = null;
  if (useLastOp.getState().op) useLastOp.setState({ op: null });
}

/** Resolves with the job when it is no longer running (undefined if it is gone from the list). */
function jobEnded(id: string): Promise<Job | undefined> {
  return new Promise((resolve) => {
    const check = () => {
      const job = getJob(id);
      if (job && job.status === 'running') return;
      unsubscribe();
      resolve(job);
    };
    const unsubscribe = useJobs.subscribe(check);
    check();
  });
}

/** Offers the operation of `edit` in the panel when its job is done and its result is in (see `adoptJobResult`). */
async function offerAfterJob(edit: LiveEdit, commandId: string, title?: (t: Dictionary) => string): Promise<void> {
  const job = await jobEnded(edit.jobId!);
  // Something else has taken over the panel meanwhile.
  if (jobEdit !== edit) return;
  jobEdit = null;
  const applied = (job?.result as { applied?: unknown } | undefined)?.applied === true;
  if (job?.status !== 'done' || !applied || !edit.adoptJobResult()) return;
  lastEdit = edit;
  useLastOp.setState({ op: { commandId, title, params: edit.params } });
}

// The panel may only ever redo its own operation: drop it as soon as anything else changes the document.
useApp.subscribe(() => {
  // (A run that started a job expects its result to change the document; whether that is the only change is checked when it is in.)
  if (lastEdit && !lastEdit.busy && !lastEdit.jobId && !lastEdit.intact()) forget();
});

/** Runs an operation and offers its parameters in the "Letzte Aktion" panel. Rejects if it fails. */
export async function runOp(commandId: string, params: Params = {}, title?: (t: Dictionary) => string): Promise<void> {
  forget();
  const edit = new LiveEdit();
  await edit.run(commandId, params);
  // A command that started a job (a big conformal unwrap) has changed nothing yet: its operation is offered when the job is done.
  if (edit.jobId) {
    jobEdit = edit;
    void offerAfterJob(edit, commandId, title);
    return;
  }
  // Offered even if nothing changed: another value (a larger merge distance, say) may well do something.
  lastEdit = edit;
  useLastOp.setState({ op: { commandId, title, params } });
}

/**
 * Offers an operation that a modal tool ran through `edit` in the "Letzte Aktion" panel, the way `runOp` does for
 * one it ran itself: the panel's changes replace the edit's run. `params` are those of its last run.
 */
export function adoptOp(edit: LiveEdit, commandId: string, params: Params, title?: (t: Dictionary) => string): void {
  forget();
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
    // The re-run had to start a job (nothing was kept to pack from): its own undone result is gone until the job is done, so the
    // panel waits for it like runOp does.
    if (lastEdit === edit && edit.jobId) {
      lastEdit = null;
      jobEdit = edit;
      useLastOp.setState({ op: null });
      void offerAfterJob(edit, op.commandId, op.title);
      return;
    }
    // A failed run leaves the previous one in place; show its values again.
    const current = useLastOp.getState().op;
    if (lastEdit === edit && current && current.params !== edit.params) useLastOp.setState({ op: { ...current, params: edit.params } });
  });
}
