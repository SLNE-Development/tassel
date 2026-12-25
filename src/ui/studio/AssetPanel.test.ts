import { describe, expect, it, vi } from 'vitest';
import { sliderMoved } from './AssetPanel';

// The panel's controls pull in the whole UI, which needs a browser; the slider does not.
vi.mock('../controls', () => ({ PickMenu: () => null }));
vi.mock('../toast', () => ({ notifySuccess: () => {} }));
vi.mock('./fields', () => ({ ColorRow: () => null, FieldRow: () => null, smallButton: '' }));
vi.mock('./studioUi', () => ({ run: async () => undefined }));

describe('the parameter sliders of the asset generator', () => {
  it('keeps the value although React clears currentTarget before it runs the updater', () => {
    const event: { currentTarget: { value: string } | null } = { currentTarget: { value: '4' } };
    let update!: (values: Record<string, number | string>) => Record<string, number | string>;
    sliderMoved(event, 'floors', (next) => (update = next));
    event.currentTarget = null;

    expect(update({ seed: 1 })).toEqual({ seed: 1, floors: 4 });
  });
});
