import { describe, expect, it, vi } from 'vitest';
import type { LiveEdit } from '../live';
import { colorCommand, colorDrag } from './colorDrag';

describe('colorDrag', () => {
  it('commits only the final colour of a drag', () => {
    const onCommit = vi.fn();
    const drag = colorDrag(() => ({ onCommit }));
    for (const c of ['#111111', '#222222', '#333333']) drag.input(c);
    expect(onCommit).not.toHaveBeenCalled();
    drag.end();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('#333333');
    drag.end();
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('with scrub handlers: every colour is a preview and the end only closes the drag', () => {
    const onCommit = vi.fn();
    const onScrub = vi.fn();
    const onScrubEnd = vi.fn();
    const drag = colorDrag(() => ({ onCommit, onScrub, onScrubEnd }));
    drag.input('#111111');
    drag.input('#222222');
    drag.end();
    expect(onScrub.mock.calls).toEqual([['#111111'], ['#222222']]);
    expect(onScrubEnd).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('colorDrag without an input event', () => {
  it('commits the picker value when change comes alone', () => {
    const onCommit = vi.fn();
    colorDrag(() => ({ onCommit })).end('#abcdef');
    expect(onCommit).toHaveBeenCalledWith('#abcdef');
  });

  it('scrubs the picker value once when change comes alone, but not after inputs', () => {
    const onScrub = vi.fn();
    const onScrubEnd = vi.fn();
    const drag = colorDrag(() => ({ onCommit: vi.fn(), onScrub, onScrubEnd }));
    drag.end('#abcdef');
    expect(onScrub.mock.calls).toEqual([['#abcdef']]);
    drag.input('#111111');
    drag.end('#111111');
    expect(onScrub.mock.calls).toEqual([['#abcdef'], ['#111111']]);
    expect(onScrubEnd).toHaveBeenCalledTimes(2);
  });
});

describe('colorDrag with a change-only pick (React onChange runs before the end)', () => {
  it('commits the picked colour and the next pick commits the new colour', () => {
    const onCommit = vi.fn();
    const drag = colorDrag(() => ({ onCommit }));
    drag.input('#111111');
    drag.end('#111111');
    drag.input('#222222');
    drag.end('#222222');
    expect(onCommit.mock.calls).toEqual([['#111111'], ['#222222']]);
  });

  it('leaves no LiveEdit open', () => {
    const edits: { apply: ReturnType<typeof vi.fn> }[] = [];
    const color = colorCommand('asset.set_overrides', (colour) => ({ colour }), () => {
      const edit = { apply: vi.fn(() => Promise.resolve()) };
      edits.push(edit);
      return edit as unknown as LiveEdit;
    });
    const drag = colorDrag(() => ({ onCommit: color.onCommit, onScrub: color.onScrub, onScrubEnd: color.onScrubEnd }));
    drag.input('#111111');
    drag.end('#111111');
    drag.input('#222222');
    drag.end('#222222');
    expect(edits).toHaveLength(2);
    expect(edits[0].apply.mock.calls).toEqual([['asset.set_overrides', { colour: '#111111' }]]);
    expect(edits[1].apply.mock.calls).toEqual([['asset.set_overrides', { colour: '#222222' }]]);
  });
});

describe('colorCommand', () => {
  it('runs every colour of a drag through one LiveEdit and starts a new one for the next drag', () => {
    const edits: { apply: ReturnType<typeof vi.fn> }[] = [];
    const makeEdit = () => {
      const edit = { apply: vi.fn(() => Promise.resolve()) };
      edits.push(edit);
      return edit as unknown as LiveEdit;
    };
    const color = colorCommand('asset.set_overrides', (colour) => ({ colour }), makeEdit);
    color.onScrub('#111111');
    color.onScrub('#222222');
    color.onScrubEnd();
    color.onScrub('#333333');
    expect(edits).toHaveLength(2);
    expect(edits[0].apply.mock.calls).toEqual([
      ['asset.set_overrides', { colour: '#111111' }],
      ['asset.set_overrides', { colour: '#222222' }],
    ]);
    expect(edits[1].apply.mock.calls).toEqual([['asset.set_overrides', { colour: '#333333' }]]);
  });
});
