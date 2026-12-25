import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppState } from '../core/state';
import { initAreaEffects, entersCameraView } from './areaEffects';
import { usePlayback } from './playback';
import { execute, useApp } from './store';

describe('entering the Render area', () => {
  it('looks through the camera only when the document has camera keys', () => {
    expect(entersCameraView('render', 'modeling', 2)).toBe(true);
    expect(entersCameraView('render', 'animation', 1)).toBe(true);
    expect(entersCameraView('render', 'modeling', 0)).toBe(false);
  });

  it('does nothing for other areas or when the area stays', () => {
    expect(entersCameraView('animation', 'modeling', 2)).toBe(false);
    expect(entersCameraView('render', 'render', 2)).toBe(false);
  });
});

describe('the camera view around the Render area', () => {
  let stop: () => void;
  beforeEach(() => {
    useApp.setState(createAppState(), true);
    usePlayback.setState({ cameraView: false });
    stop = initAreaEffects();
  });
  afterEach(() => stop());

  const keyCamera = () => execute('anim.set_camera_key', { frame: 0, position: [0, 0, 5], target: [0, 0, 0], fov: 50 });
  const go = (workspace: string) => execute('app.set_workspace', { workspace });

  it('turns it on in Render and puts it back when Render is left', async () => {
    await keyCamera();
    await go('render');
    expect(usePlayback.getState().cameraView).toBe(true);
    await go('animation');
    expect(usePlayback.getState().cameraView).toBe(false);
  });

  it('keeps what the user chose meanwhile, and leaves a view that was on alone', async () => {
    await keyCamera();
    await go('render');
    usePlayback.setState({ cameraView: false });
    await go('modeling');
    expect(usePlayback.getState().cameraView).toBe(false);
    usePlayback.setState({ cameraView: true });
    await go('render');
    await go('modeling');
    expect(usePlayback.getState().cameraView).toBe(true);
  });

  it('does nothing without camera keys', async () => {
    await go('render');
    expect(usePlayback.getState().cameraView).toBe(false);
  });
});
