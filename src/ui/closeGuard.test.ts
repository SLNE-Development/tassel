import { describe, expect, it } from 'vitest';
import { closeDecision, safeCloseDecision, setAppCrashed, useCrashState } from './closeGuard';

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
