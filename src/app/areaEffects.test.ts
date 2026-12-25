import { describe, expect, it } from 'vitest';
import { entersCameraView } from './areaEffects';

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
