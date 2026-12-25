// A drag in the system colour picker as one change: the pure parts of the studio colour row.
import { LiveEdit } from '../live';

/** What a colour row reports: previews while dragging, or just the final colour. */
export interface ColorDragHandlers {
  /** Called for every colour of a drag; when given, the owner shows the preview (and `onCommit` is not used). */
  onScrub?(value: string): void;
  /** The drag is over (only with `onScrub`). */
  onScrubEnd?(): void;
  /** The final colour; with `onScrub`, only typed values come here. */
  onCommit(value: string): void;
}

/**
 * React fires `onChange` for every movement in the colour picker; the native `change` event marks its end.
 * `input` takes each colour of a drag, `end` closes it. Without `onScrub`, only the final colour is committed,
 * so a drag runs one command instead of one per colour.
 */
export function colorDrag(current: () => ColorDragHandlers): { input(value: string): void; end(fallback?: string): void } {
  let latest: string | null = null;
  return {
    input(value) {
      latest = value;
      current().onScrub?.(value);
    },
    /** `fallback` is the picker's value, used when `change` came without any `input` before it. */
    end(fallback) {
      const sawInput = latest !== null;
      const value = latest ?? fallback ?? null;
      latest = null;
      const handlers = current();
      if (handlers.onScrub) {
        if (!sawInput && value !== null) handlers.onScrub(value);
        handlers.onScrubEnd?.();
      } else if (value !== null) handlers.onCommit(value);
    },
  };
}

/**
 * A colour that a command sets, as one undo step per drag: every colour of the drag replaces the
 * previous one (so no unused materials or history steps pile up), `onScrubEnd` closes the step.
 */
export function colorCommand(commandId: string, paramsOf: (value: string) => Record<string, unknown>, makeEdit: () => LiveEdit = () => new LiveEdit()) {
  let edit: LiveEdit | null = null;
  return {
    onScrub(value: string) {
      void (edit ??= makeEdit()).apply(commandId, paramsOf(value));
    },
    onScrubEnd() {
      edit = null;
    },
    /** A typed colour: one command, one step. */
    onCommit(value: string) {
      void new LiveEdit().apply(commandId, paramsOf(value));
    },
  };
}
