import { describe, expect, it } from 'vitest';
import { failedKeyDrag, keyDragFrame, moveKeyCall, releasedKeyDrag } from './keyDrag';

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

describe('releasing a dragged key', () => {
  const moved = { row: 'a', from: 3, to: 8, documentId: 'doc-1' };

  it('moves it in the document it was pressed in', () => {
    expect(releasedKeyDrag(moved, '__camera__', { 'doc-1': {}, 'doc-2': {} })).toEqual(moveKeyCall(moved, '__camera__'));
  });

  it('runs no command when that document was closed during the drag', () => {
    expect(releasedKeyDrag(moved, '__camera__', { 'doc-2': {} })).toBe('gone');
  });

  it('does nothing when the key stayed on its frame', () => {
    expect(releasedKeyDrag({ ...moved, to: 3 }, '__camera__', {})).toBeNull();
    expect(releasedKeyDrag(null, '__camera__', {})).toBeNull();
  });
});

describe('a key move that failed in the command queue', () => {
  const raw = new Error('Document "doc-1" does not exist');

  it('is told as gone when the document was closed while the move waited', () => {
    const shown = failedKeyDrag(raw, 'doc-1', { 'doc-2': {} }, 'gone');
    expect(shown).toBeInstanceOf(Error);
    expect((shown as Error).message).toBe('gone');
  });

  it('keeps any other error as it is', () => {
    expect(failedKeyDrag(raw, 'doc-1', { 'doc-1': {} }, 'gone')).toBe(raw);
  });
});
