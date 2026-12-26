import { describe, expect, it } from 'vitest';
import type { DeviceCode, GitHubUser } from '../../bridge/projects';
import { signInFlow } from './signInFlow';

const code = (userCode: string): DeviceCode => ({ userCode, verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5 });
const user: GitHubUser = { id: 7, login: 'steve', name: null, avatarUrl: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

/** The flow with a fake desktop side whose calls are answered by the test. */
function setup() {
  const starts: ReturnType<typeof deferred<DeviceCode>>[] = [];
  const waits: ReturnType<typeof deferred<GitHubUser>>[] = [];
  const seen = { code: null as string | null, waiting: false, users: [] as string[], errors: [] as unknown[] };
  const next = <T>(list: ReturnType<typeof deferred<T>>[]) => {
    list.push(deferred<T>());
    return list.at(-1)!.promise;
  };
  const flow = signInFlow(
    { loginStart: () => next(starts), loginWait: () => next(waits), loginCancel: async () => undefined },
    {
      code: (device) => (seen.code = device?.userCode ?? null),
      waiting: (waiting) => (seen.waiting = waiting),
      signedIn: (who) => void seen.users.push(who.login),
      failed: (error) => void seen.errors.push(error),
    },
  );
  return { flow, starts, waits, seen };
}

describe('GitHub sign-in attempts', () => {
  it('shows the code and then the account', async () => {
    const { flow, starts, waits, seen } = setup();
    void flow.start();
    starts[0]!.resolve(code('AAAA'));
    await settle();
    expect(seen).toMatchObject({ code: 'AAAA', waiting: true });
    waits[0]!.resolve(user);
    await settle();
    expect(seen).toMatchObject({ waiting: false, users: ['steve'], errors: [] });
  });

  it('keeps the new code when the cancelled attempt fails later', async () => {
    const { flow, starts, waits, seen } = setup();
    void flow.start();
    starts[0]!.resolve(code('AAAA'));
    await settle();
    flow.cancel();
    void flow.start();
    starts[1]!.resolve(code('BBBB'));
    await settle();
    waits[0]!.reject('The GitHub sign-in was cancelled.');
    await settle();
    expect(seen).toMatchObject({ code: 'BBBB', waiting: true, errors: [] });
  });

  it('does not go on to wait when the start of a cancelled attempt returns late', async () => {
    const { flow, starts, waits, seen } = setup();
    void flow.start();
    flow.cancel();
    starts[0]!.resolve(code('AAAA'));
    await settle();
    expect(waits).toHaveLength(0);
    expect(seen).toMatchObject({ code: null, waiting: false, errors: [] });
  });

  it('reports why the current attempt failed', async () => {
    const { flow, starts, seen } = setup();
    void flow.start();
    starts[0]!.reject('offline');
    await settle();
    expect(seen).toMatchObject({ code: null, waiting: false, errors: ['offline'] });
  });
});
