// Command helper of the studio panels.
import { execute } from '../../app/store';
import { notifyError } from '../toast';

/** Runs a studio command, showing a failure as a toast; resolves undefined then. */
export async function run<T = unknown>(id: string, params?: unknown): Promise<T | undefined> {
  try {
    return (await execute(id, params)) as T;
  } catch (error) {
    notifyError(error);
    return undefined;
  }
}
