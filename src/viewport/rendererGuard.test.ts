import { describe, expect, it, vi } from 'vitest';
import { RendererGuard } from './rendererGuard';

describe('RendererGuard', () => {
  it('lets pictures through while the renderer works', () => {
    expect(() => new RendererGuard().assertAvailable()).not.toThrow();
  });

  it('rejects pictures with a clear error after the device was lost, and reports it once', () => {
    const seen = vi.fn();
    const guard = new RendererGuard(seen);
    guard.markLost('GPU reset');
    guard.markLost('again');
    expect(() => guard.assertAvailable()).toThrow(/graphics device was lost \(GPU reset\)/);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0][0].reason).toBe('lost');
  });

  it('reports a renderer that could not be initialised', () => {
    const seen = vi.fn();
    const guard = new RendererGuard(seen);
    guard.markInitFailed(new Error('no adapter'));
    expect(() => guard.assertAvailable()).toThrow(/could not be started: no adapter/);
    expect(seen.mock.calls[0][0].reason).toBe('init-failed');
  });
});
