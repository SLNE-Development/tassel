// The drag that moves the selected UVs: the document follows it while it runs, and it ends as one undo step.
import { execute } from '../../app/store';
import { LiveEdit } from '../live';
import { notifyError } from '../toast';

export class MoveDrag {
  /** The offset in UV units from where the drag started. */
  du = 0;
  dv = 0;
  released = false;
  private readonly edit = new LiveEdit();
  /** The offset last handed to the edit; `done` resolves when it has run. */
  private sent: { du: number; dv: number; done: Promise<void> } | null = null;
  private busy = false;
  private stale = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Ignored once released: the pointer still moves over the view while the last command is waiting. */
  move(du: number, dv: number): void {
    if (this.released) return;
    this.du = du;
    this.dv = dv;
    this.follow();
  }

  /** Ends the drag at its last position. Resolves once the document has it, however long commands before it take. */
  release(): Promise<unknown> {
    const { du, dv, edit } = this;
    this.released = true;
    clearTimeout(this.timer);
    const back = du === 0 && dv === 0;
    // Already there, or on its way: the step must not run again. `uv.transform` moves relative to where the
    // faces are, so after another command's change it would move them a second time.
    if (!back && this.sent?.du === du && this.sent.dv === dv) return this.sent.done;
    return (
      (back && !edit.applied && !edit.busy ? Promise.resolve() : edit.apply('uv.transform', { translate: [du, dv] }))
        // Dragged back to where it started: nothing happened, so no undo step either.
        .then(() => (back && edit.applied && edit.intact() ? execute('history.undo') : undefined))
        .catch(notifyError)
    );
  }

  /**
   * Lets the document (and with it the 3D view) follow the drag. Replacing the mesh costs time that
   * grows with its size, so it happens only as often as leaves most of the time to the drag itself,
   * whose preview in the UV editor never waits for it.
   */
  private follow(): void {
    this.stale = true;
    if (this.busy) return;
    this.busy = true;
    this.stale = false;
    const started = performance.now();
    const { du, dv } = this;
    const done = this.edit.apply('uv.transform', { translate: [du, dv] });
    this.sent = { du, dv, done };
    void done.finally(() => {
      this.timer = setTimeout(
        () => {
          this.busy = false;
          if (this.stale && !this.released) this.follow();
        },
        Math.max(50, (performance.now() - started) * 4),
      );
    });
  }
}
