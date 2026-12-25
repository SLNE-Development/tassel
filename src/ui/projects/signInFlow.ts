import type { DeviceCode, GitHubUser } from '../../bridge/projects';

// The attempts of the GitHub device sign-in, apart from the dialog so that they can be tested.

export interface SignInApi {
  loginStart(): Promise<DeviceCode>;
  loginWait(): Promise<GitHubUser>;
  loginCancel(): Promise<unknown>;
}

export interface SignInView {
  code(code: DeviceCode | null): void;
  waiting(waiting: boolean): void;
  signedIn(user: GitHubUser): void;
  failed(error: unknown): void;
}

/** Attempts are numbered: what a cancelled or older one still brings back is ignored. */
export function signInFlow(api: SignInApi, view: SignInView) {
  let attempt = 0;
  return {
    async start(): Promise<void> {
      const mine = ++attempt;
      view.waiting(true);
      try {
        const code = await api.loginStart();
        // Waiting now would wait for the code of a newer attempt.
        if (mine !== attempt) return;
        view.code(code);
        const user = await api.loginWait();
        if (mine !== attempt) return;
        view.waiting(false);
        view.signedIn(user);
      } catch (error) {
        if (mine !== attempt) return;
        view.failed(error);
        view.code(null);
        view.waiting(false);
      }
    },
    cancel(): void {
      attempt++;
      void api.loginCancel().catch(() => undefined);
      view.code(null);
      view.waiting(false);
    },
  };
}
