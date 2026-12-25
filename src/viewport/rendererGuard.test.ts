import { describe, expect, it, vi } from 'vitest';
import { de } from '../i18n/de';
import { en } from '../i18n/en';
import { RebuildCounter, RendererGuard, rebuildStep, unavailableNotice, type Unavailable } from './rendererGuard';

describe('unavailableNotice', () => {
  const lost: Unavailable = { reason: 'lost', detail: 'GPU reset', message: '' };

  it('says that a lost device is rebuilt, or that the viewport stays off after the last rebuild', () => {
    expect(unavailableNotice(lost, 'rebuilding', 3, en.viewportNotices)).toBe('The graphics device was lost (GPU reset). The 3D viewport is being rebuilt.');
    expect(unavailableNotice(lost, 'given-up', 3, en.viewportNotices)).toMatch(/rebuilt 3 times and stays off now/);
    expect(unavailableNotice({ ...lost, detail: '' }, 'none', 3, de.viewportNotices)).toBe('Die Verbindung zur Grafikkarte ist verloren gegangen (Grund unbekannt).');
  });

  it('reports a failed start in the user language, with a restart hint', () => {
    const failed: Unavailable = { reason: 'init-failed', detail: 'no adapter', message: '' };
    expect(unavailableNotice(failed, 'none', 3, de.viewportNotices)).toBe('Die 3D-Ansicht konnte nicht gestartet werden: no adapter Starte Tessel neu.');
    expect(unavailableNotice(failed, 'none', 3, en.viewportNotices)).toBe('The 3D viewport could not be started: no adapter Restart Tessel.');
  });

  it('says that a failed start after a rebuild is retried, or that the viewport stays off', () => {
    const failed: Unavailable = { reason: 'init-failed', detail: 'no adapter', message: '' };
    expect(unavailableNotice(failed, 'rebuilding', 3, en.viewportNotices)).toBe('The 3D viewport could not be started: no adapter The 3D viewport is being rebuilt.');
    expect(unavailableNotice(failed, 'given-up', 3, en.viewportNotices)).toMatch(/rebuilt 3 times and stays off now\. Restart Tessel\.$/);
  });
});

describe('rebuildStep', () => {
  const lost: Unavailable = { reason: 'lost', detail: '', message: '' };
  const failed: Unavailable = { reason: 'init-failed', detail: '', message: '' };

  it('rebuilds a lost device up to the limit', () => {
    expect(rebuildStep(lost, 0, 3)).toBe('rebuilding');
    expect(rebuildStep(lost, 3, 3)).toBe('given-up');
  });

  it('does not retry a first start that fails, but counts a failed start after a rebuild as an attempt', () => {
    expect(rebuildStep(failed, 0, 3)).toBe('none');
    expect(rebuildStep(failed, 1, 3)).toBe('rebuilding');
    expect(rebuildStep(failed, 3, 3)).toBe('given-up');
  });
});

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

describe('RebuildCounter', () => {
  const lost: Unavailable = { reason: 'lost', detail: '', message: '' };

  it('rebuilds three times, and again once an engine ran for 30 seconds', () => {
    vi.useFakeTimers();
    const counter = new RebuildCounter(3, 30_000);
    const steps = [];
    for (let i = 0; i < 4; i++) {
      const stop = counter.engineStarted();
      vi.advanceTimersByTime(29_999);
      steps.push(counter.next(lost));
      stop();
    }
    expect(steps).toEqual(['rebuilding', 'rebuilding', 'rebuilding', 'given-up']);

    // A disposed engine's time does not count.
    vi.advanceTimersByTime(30_000);
    expect(counter.next(lost)).toBe('given-up');

    counter.engineStarted();
    vi.advanceTimersByTime(30_000);
    expect(counter.next(lost)).toBe('rebuilding');
    vi.useRealTimers();
  });
});
