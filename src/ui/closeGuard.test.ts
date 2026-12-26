import { describe, expect, it } from 'vitest';
import { closeDecision, mayQuitAfterSave, safeCloseDecision, setAppCrashed, useCrashState } from './closeGuard';

describe('closeDecision', () => {
  it('closes when nothing is unsaved, crashed or not', () => {
    expect(closeDecision(0, false)).toBe('close');
    expect(closeDecision(0, true)).toBe('close');
  });

  it('asks with the Quit dialog while the app runs', () => {
    expect(closeDecision(2, false)).toBe('quit-dialog');
  });

  it('hands over to the crash screen after a crash, never closing dirty documents silently', () => {
    expect(closeDecision(1, true)).toBe('crash-screen');
  });
});

describe('closeDecision with running work', () => {
  it('asks although everything is saved', () => {
    expect(closeDecision(0, false, 1)).toBe('quit-dialog');
    expect(closeDecision(0, true, 1)).toBe('crash-screen');
  });

  it('counts a busy check that throws as busy', () => {
    const broken = () => {
      throw new Error('jobs broken');
    };
    expect(safeCloseDecision(() => 0, false, broken)).toBe('quit-dialog');
    expect(safeCloseDecision(() => 0, true, broken)).toBe('crash-screen');
    expect(safeCloseDecision(() => 0, false, () => 0)).toBe('close');
  });
});

describe('mayQuitAfterSave', () => {
  const saved = { status: 'saved' } as const;
  it('quits after everything was saved and only work the dialog named still runs', () => {
    expect(mayQuitAfterSave(saved, ['Export'], [])).toBe(true);
    expect(mayQuitAfterSave(saved, ['Export'], ['Export'])).toBe(true);
  });

  it('does not quit when something was not saved', () => {
    expect(mayQuitAfterSave({ status: 'incomplete', failed: [], unsaved: ['a'], textures: [] }, [], [])).toBe(false);
    expect(mayQuitAfterSave({ status: 'cancelled', failed: [], unsaved: ['a'], textures: [] }, [], [])).toBe(false);
  });

  it('does not quit when work started that the dialog did not name', () => {
    expect(mayQuitAfterSave(saved, [], ['Render'])).toBe(false);
  });
});

describe('crash state', () => {
  it('resets the close request counter when the flag changes', () => {
    setAppCrashed(true);
    useCrashState.setState({ closeRequests: 3 });
    setAppCrashed(true);
    expect(useCrashState.getState().closeRequests).toBe(3);
    setAppCrashed(false);
    expect(useCrashState.getState()).toEqual({ crashed: false, closeRequests: 0 });
  });
});

describe('safeCloseDecision', () => {
  const broken = () => {
    throw new Error('store broken');
  };
  it('never closes silently or gets stuck when the dirty check throws', () => {
    expect(safeCloseDecision(broken, false)).toBe('quit-dialog');
    expect(safeCloseDecision(broken, true)).toBe('crash-screen');
  });
  it('uses the count when the check works', () => {
    expect(safeCloseDecision(() => 0, false)).toBe('close');
    expect(safeCloseDecision(() => 2, false)).toBe('quit-dialog');
  });
});
