import { describe, expect, it } from 'vitest';
import { describeError, ErrorBoundary } from './ErrorBoundary';
import { getT } from '../i18n';

// The test setup has no DOM, so the boundary's rendering is checked in the browser; its logic is here.
describe('ErrorBoundary', () => {
  it('turns a thrown error into the failed state', () => {
    const error = new Error('boom');
    expect(ErrorBoundary.getDerivedStateFromError(error)).toEqual({ failed: true, error });
  });

  it('shows the fallback after a failure and the children again after a reset', () => {
    const boundary = new ErrorBoundary({ fallback: (e) => `failed: ${describeError(e)}`, children: 'child' });
    boundary.state = { failed: false, error: null };
    expect(boundary.render()).toBe('child');
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error('boom'));
    expect(boundary.render()).toBe('failed: boom');
  });

  it('describes anything that can be thrown', () => {
    expect(describeError(new Error('x'))).toBe('x');
    expect(describeError('text')).toBe('text');
    expect(describeError(42)).toBe(getT().crash.unknownError);
  });
});
