import { describe, expect, it } from 'vitest';
import { XYZ_FLOOR_SAMPLE, XYZ_HYSTERESIS, XYZ_LABEL_WIDTH, xyzMode, xyzSample } from './xyzLayout';

describe('xyzSample', () => {
  it('is at least the floor sample, so that typical values stay side by side', () => {
    expect(xyzSample(['0', '1', '22,5'])).toBe(XYZ_FLOOR_SAMPLE);
    expect(xyzSample([])).toBe(XYZ_FLOOR_SAMPLE);
  });

  it('is the longest value as it is shown, with its sign', () => {
    expect(xyzSample(['0', '-12,345', '99,999'])).toBe('-12,345');
    expect(xyzSample(['12,3456'])).toBe('12,3456');
  });
});

describe('xyzMode', () => {
  const need = 52;
  const gap = 4;
  const rowWidth = XYZ_LABEL_WIDTH + 3 * need + 3 * gap;
  const stackedWidth = 3 * need + 2 * gap;

  it('keeps the name on the left while every field shows its value', () => {
    expect(xyzMode(rowWidth, need, gap)).toBe('row');
    expect(xyzMode(400, need, gap)).toBe('row');
    expect(xyzMode(rowWidth - 1, need, gap)).toBe('stacked');
  });

  it('puts the fields one per line when a third of the width is too little', () => {
    expect(xyzMode(stackedWidth, need, gap)).toBe('stacked');
    expect(xyzMode(stackedWidth - 1, need, gap)).toBe('column');
    expect(xyzMode(10, need, gap)).toBe('column');
  });

  it('moves to a more compact mode at once', () => {
    expect(xyzMode(rowWidth - 1, need, gap, 'row')).toBe('stacked');
    expect(xyzMode(stackedWidth - 1, need, gap, 'stacked')).toBe('column');
  });

  it('comes back to a more spacious mode only with room to spare', () => {
    expect(xyzMode(rowWidth, need, gap, 'stacked')).toBe('stacked');
    expect(xyzMode(rowWidth + XYZ_HYSTERESIS - 1, need, gap, 'stacked')).toBe('stacked');
    expect(xyzMode(rowWidth + XYZ_HYSTERESIS, need, gap, 'stacked')).toBe('row');
    expect(xyzMode(stackedWidth + XYZ_HYSTERESIS - 1, need, gap, 'column')).toBe('column');
    expect(xyzMode(stackedWidth + XYZ_HYSTERESIS, need, gap, 'column')).toBe('stacked');
  });

  it('is as spacious as the room allows after a longer way back', () => {
    expect(xyzMode(rowWidth + 100, need, gap, 'column')).toBe('row');
  });

  it('shows a default panel (248 px inside) with short values side by side and long ones stacked', () => {
    expect(xyzMode(264, 46, 4)).toBe('row');
    expect(xyzMode(264, 70, 4)).toBe('stacked');
  });

  it('stacks sooner with a wider name column', () => {
    expect(xyzMode(200, 40, 4, 'row', 40)).toBe('row');
    expect(xyzMode(200, 40, 4, 'row', 74)).toBe('stacked');
  });
});
