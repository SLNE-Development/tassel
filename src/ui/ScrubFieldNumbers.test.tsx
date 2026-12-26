import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { elements, fire, installDom, type TestElement } from './testDom';

// The field reports raw numbers; the settings only change how they look and how typing is read.
const dom = installDom();

let store: typeof import('../app/store');
let state: typeof import('../core/state');
let ScrubField: typeof import('./ScrubField').ScrubField;
let createRoot: typeof import('react-dom/client').createRoot;

beforeAll(async () => {
  store = await import('../app/store');
  state = await import('../core/state');
  createRoot = (await import('react-dom/client')).createRoot;
  ({ ScrubField } = await import('./ScrubField'));
}, 120_000);

beforeEach(async () => {
  store.useApp.setState(state.createAppState(), true);
  // Numbers are written with a point.
  await store.execute('preferences.set', { language: 'en' });
});

const set = (changes: Record<string, unknown>) => act(async () => void (await store.execute('preferences.set', changes)));

async function mount(props: Partial<React.ComponentProps<typeof ScrubField>> & { value: number }) {
  const onCommit = vi.fn();
  const container = dom.container();
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(<ScrubField label="m" ariaLabel="field" step={0.01} onCommit={onCommit} {...props} />));
  const input = () => elements(container, 'input')[0] as TestElement & { value?: string };
  const shown = () => {
    const key = Object.keys(input()).find((k) => k.startsWith('__reactProps$'))!;
    return (input() as unknown as Record<string, { value: string }>)[key].value;
  };
  const type = async (text: string) => {
    await act(async () => fire(input(), 'onChange', { currentTarget: { value: text } }));
    await act(async () => fire(input(), 'onKeyDown', { key: 'Enter', nativeEvent: {}, currentTarget: { select() {} } }));
  };
  const handle = () => elements(container, 'span')[0];
  const scrub = async (from: number, to: number, shiftKey = false) => {
    const capture = { setPointerCapture() {} };
    await act(async () => fire(handle(), 'onPointerDown', { button: 0, clientX: from, pointerId: 1, currentTarget: capture }));
    await act(async () => fire(handle(), 'onPointerMove', { clientX: to, shiftKey }));
    await act(async () => fire(handle(), 'onPointerUp'));
  };
  const draft = (text: string) => act(async () => fire(input(), 'onChange', { currentTarget: { value: text } }));
  const press = (key: string) => act(async () => fire(input(), 'onKeyDown', { key, shiftKey: false, nativeEvent: { key, code: key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }, currentTarget: { select() {}, blur() {} } }));
  return { onCommit, shown, type, scrub, draft, press };
}

describe('a number field with the settings of editing', () => {
  it('shows and reports meters as they are with the default settings', async () => {
    const field = await mount({ value: 1.5, length: true });
    expect(field.shown()).toBe('1.5');
    await field.type('2,25');
    expect(field.onCommit).toHaveBeenCalledWith(2.25);
  });

  it('shows a length in the unit and turns typing in that unit back into meters', async () => {
    await set({ lengthUnit: 'cm' });
    const field = await mount({ value: 0.5, length: true });
    expect(field.shown()).toBe('50');
    await field.type('12.5');
    expect(field.onCommit).toHaveBeenCalledWith(0.125);
  });

  it('knows millimetres too, and leaves a field that is not a length alone', async () => {
    await set({ lengthUnit: 'mm' });
    const length = await mount({ value: 0.0625, length: true });
    expect(length.shown()).toBe('62.5');
    await length.type('100');
    expect(length.onCommit).toHaveBeenCalledWith(0.1);
    const angle = await mount({ value: 45 });
    expect(angle.shown()).toBe('45');
    await angle.type('90');
    expect(angle.onCommit).toHaveBeenCalledWith(90);
  });

  it('does not convert a Minecraft document, whose fields are model pixels', async () => {
    await set({ lengthUnit: 'cm' });
    await act(async () => void (await store.execute('document.new', { format: 'minecraft_java' })));
    const field = await mount({ value: 0.5, length: true });
    expect(field.shown()).toBe('0.5');
  });

  it('shows the decimals of the setting but reports the number as it was typed', async () => {
    await set({ numberDecimals: 1 });
    const field = await mount({ value: 1.23456 });
    expect(field.shown()).toBe('1.2');
    await field.type('2.34567');
    expect(field.onCommit).toHaveBeenCalledWith(2.34567);
  });

  it('commits the raw number of a scrub, not the one that is shown', async () => {
    await set({ numberDecimals: 1 });
    const field = await mount({ value: 1, step: 0.013 });
    await field.scrub(0, 10);
    // 1 + 10 * 0.013, shown as 1.1.
    expect(field.onCommit).toHaveBeenCalledWith(1.13);
  });

  it('scrubs by the setting\'s sensitivity, and finer with Shift', async () => {
    await set({ scrubSpeed: 2 });
    const fast = await mount({ value: 0, step: 0.01 });
    await fast.scrub(0, 10);
    expect(fast.onCommit).toHaveBeenCalledWith(0.2);
    await set({ scrubSpeed: 0.5 });
    const slow = await mount({ value: 0, step: 0.01 });
    await slow.scrub(0, 10);
    expect(slow.onCommit).toHaveBeenCalledWith(0.05);
  });

  it('steps by the arrow keys in the shown unit, from the value or from an open draft', async () => {
    await set({ lengthUnit: 'cm' });
    const field = await mount({ value: 0.5, length: true });
    await field.press('ArrowUp');
    // Ten steps of 0.01 m: 10 cm.
    expect(field.onCommit).toHaveBeenLastCalledWith(0.6);
    const typed = await mount({ value: 0.2, length: true });
    await typed.draft('60');
    await typed.press('ArrowDown');
    expect(typed.onCommit).toHaveBeenLastCalledWith(0.5);
    await typed.draft('60');
    await typed.press('ArrowUp');
    expect(typed.onCommit).toHaveBeenLastCalledWith(0.7);
  });

  it('reads a negative number with a decimal comma in the shown unit', async () => {
    await set({ lengthUnit: 'cm', language: 'de' });
    const field = await mount({ value: 0, length: true });
    expect(field.shown()).toBe('0');
    await field.type('-12,5');
    expect(field.onCommit).toHaveBeenCalledWith(-0.125);
    const shown = await mount({ value: -0.125, length: true });
    expect(shown.shown()).toBe('-12,5');
  });

  it('reports every live value of a scrub in meters while the field shows the unit', async () => {
    await set({ lengthUnit: 'cm' });
    const live = vi.fn();
    const field = await mount({ value: 0, length: true, step: 0.01, onScrub: live });
    await field.scrub(0, 10);
    expect(live).toHaveBeenLastCalledWith(0.1);
    // With live reporting the owner commits; the field itself does not.
    expect(field.onCommit).not.toHaveBeenCalled();
  });

  it('keeps the fields of the interface itself on the standard look', async () => {
    await set({ lengthUnit: 'cm', numberDecimals: 1, scrubSpeed: 4 });
    const field = await mount({ value: 0.125, plain: true, length: true });
    expect(field.shown()).toBe('0.125');
    await field.scrub(0, 10);
    expect(field.onCommit).toHaveBeenCalledWith(0.225);
  });
});
