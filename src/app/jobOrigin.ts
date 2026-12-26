// Who asked for the command that is about to start a job from inside the command itself (skin.auto_weights): commands do not
// see the call's options, so the job wrapper (commandJobs.ts) leaves the origin here and the job service takes it.
import type { JobOrigin } from '../core/jobs';

let pending: JobOrigin | undefined;

/** Called right before the command runs, in the same tick. */
export function noteJobOrigin(origin: JobOrigin | undefined): void {
  pending = origin;
}

/** The noted origin, once. */
export function takeJobOrigin(): JobOrigin | undefined {
  const origin = pending;
  pending = undefined;
  return origin;
}
