import { describe, expect, it, vi } from 'vitest';
import { commitText } from './fields';

const input = (value: string) => ({ value, isConnected: true });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('commitText', () => {
  it('resets the input when a commit is rejected and the value stays', async () => {
    const el = input('');
    const onCommit = vi.fn();
    commitText(el, () => 'Format', onCommit);
    expect(onCommit).toHaveBeenCalledWith('');
    await tick();
    expect(el.value).toBe('Format');
  });

  it('keeps the text once the stored value follows it, also for async commits', async () => {
    let stored = 'Format';
    const el = input('  Renamed ');
    commitText(el, () => stored, async () => {
      await tick();
      stored = 'Renamed';
      el.isConnected = false; // the changed value rebuilds the input (key={value})
    });
    await tick();
    await tick();
    expect(el.value).toBe('  Renamed ');
  });

  it('leaves an input alone that was rebuilt in the meantime', async () => {
    const el = input('x');
    commitText(el, () => 'Format', () => void (el.isConnected = false));
    await tick();
    expect(el.value).toBe('x');
  });

  it('does not overwrite text the user started typing again while the commit ran', async () => {
    const el = { value: 'bad', isConnected: true, ownerDocument: { activeElement: null as unknown } };
    commitText(el, () => 'Format', async () => {
      await tick();
      el.ownerDocument.activeElement = el;
      el.value = 'ba'; // refocused and typing
    });
    await tick();
    await tick();
    expect(el.value).toBe('ba');
  });

  it('trims an unchanged text without committing', () => {
    const el = input('Format ');
    const onCommit = vi.fn();
    commitText(el, () => 'Format', onCommit);
    expect(onCommit).not.toHaveBeenCalled();
    expect(el.value).toBe('Format');
  });
});
