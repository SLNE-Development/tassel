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
    // Already there: nothing to re-run. A re-run would queue an undo behind whatever is running now, and
    // that undo would then take back the other command's change instead of this drag's.
    const applied = edit.params.translate as [number, number] | undefined;
    if (!back && !edit.busy && edit.applied && edit.intact() && applied?.[0] === du && applied[1] === dv) return Promise.resolve();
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
    void this.edit.apply('uv.transform', { translate: [this.du, this.dv] }).finally(() => {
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
