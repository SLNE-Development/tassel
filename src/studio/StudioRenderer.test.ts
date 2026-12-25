import { NodeFrame, NodeUpdateType, type WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { frameCounter } from './StudioRenderer';

/** Three's own node frame, and a node that draws once per frame as its passes do. */
function rig() {
  const nodeFrame = new NodeFrame();
  // As in a renderer, whose animation loop has counted once before anything is drawn.
  nodeFrame.update();
  let drawn = 0;
  const pass = {
    getUpdateBeforeType: () => NodeUpdateType.FRAME,
    updateReference: () => pass,
    updateBefore: () => void drawn++,
  };
  const renderer = { _nodes: { nodeFrame } } as unknown as WebGPURenderer;
  return { nodeFrame, renderer, render: () => nodeFrame.updateBeforeNode(pass as never), drawn: () => drawn };
}

describe('frameCounter', () => {
  it('is needed: without it the renders of one task draw once', () => {
    const { render, drawn } = rig();
    for (let i = 0; i < 8; i++) render();
    expect(drawn()).toBe(1);
  });

  it('lets every render of one task draw the passes again', () => {
    const { renderer, render, drawn } = rig();
    const next = frameCounter(renderer);
    for (let i = 0; i < 8; i++) {
      next();
      render();
    }
    expect(drawn()).toBe(8);
  });

  it('does not count on where the animation loop already has', () => {
    const { nodeFrame, renderer, render, drawn } = rig();
    const next = frameCounter(renderer);
    next();
    render();
    for (let i = 0; i < 6; i++) {
      nodeFrame.update();
      const frame = nodeFrame.frameId;
      next();
      render();
      expect(nodeFrame.frameId).toBe(frame);
    }
    expect(drawn()).toBe(7);
  });

  it('does nothing with a three that keeps its frame elsewhere', () => {
    for (const renderer of [{}, { _nodes: {} }, { _nodes: { nodeFrame: { frameId: 0 } } }]) {
      const next = frameCounter(renderer as unknown as WebGPURenderer);
      expect(() => (next(), next())).not.toThrow();
    }
  });
});
