import { describe, expect, it } from 'vitest';
import { keyDragFrame, moveKeyCall } from './keyDrag';

describe('key drag command', () => {
  it('targets the document the key was pressed in', () => {
    const call = moveKeyCall({ row: 'a', from: 3, to: 8, documentId: 'doc-1' }, '__camera__');
    expect(call.options).toEqual({ documentId: 'doc-1' });
    expect(call.params).toEqual({ ids: ['a'], frame: 3, toFrame: 8 });
    expect(moveKeyCall({ row: '__camera__', from: 1, to: 2, documentId: 'd' }, '__camera__').params).toEqual({ camera: true, frame: 1, toFrame: 2 });
  });
});

// 100 frames over 1000 px with 14 px padding: about 9.7 px per frame.
const scale = { start: 0, end: 100, width: 1000 };

describe('key marker dragging', () => {
  const press = { x: 300, from: 30 };

  it('ignores a one pixel wobble while clicking', () => {
    expect(keyDragFrame(press, 301, scale, false, 1000)).toBeNull();
    expect(keyDragFrame(press, 298, scale, false, 1000)).toBeNull();
  });

  it('moves by the dragged distance, not to the frame under the pointer', () => {
    // Pressed 3 px right of the centre, dragged one frame (about 9.7 px).
    expect(keyDragFrame(press, 310, scale, false, 1000)).toBe(31);
    expect(keyDragFrame(press, 290, scale, false, 1000)).toBe(29);
  });

  it('stays active once started and clamps to the valid frames', () => {
    expect(keyDragFrame(press, 300, scale, true, 1000)).toBe(30);
    expect(keyDragFrame(press, -5000, scale, true, 1000)).toBe(0);
    expect(keyDragFrame(press, 5000, scale, true, 50)).toBe(50);
  });
});
