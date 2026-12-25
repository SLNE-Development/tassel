import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

// A marker instead of the real field: the markup then tells a NumberField from a raw number input.
vi.mock('./NumberField', () => ({
  NumberField: (props: { 'aria-label'?: string }) => <input data-number-field="" aria-label={props['aria-label']} />,
}));

const { ScatterBody } = await import('./SceneDialogs');

describe('scatter dialog number fields (#316)', () => {
  it('uses NumberField for every number and no raw number input', () => {
    const markup = renderToStaticMarkup(<ScatterBody onDone={() => {}} />);
    expect(markup.match(/data-number-field/g)?.length).toBeGreaterThanOrEqual(5);
    expect(markup).not.toContain('type="number"');
  });
});
