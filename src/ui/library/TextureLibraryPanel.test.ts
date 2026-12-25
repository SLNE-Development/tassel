import { describe, expect, it, vi } from 'vitest';

import { dragLeft } from './TextureLibraryPanel';

// Modules the panel pulls in reach for the window while they load; only its pure decision is tested.
vi.hoisted(() => vi.stubGlobal('window', { innerWidth: 0, innerHeight: 0, addEventListener() {} }));

/** The panel with one child, as far as `contains` is concerned. */
const child = {} as Node;
const panel: Pick<Node, 'contains'> = { contains: (node) => node === panel || node === child };

describe('texture library drop highlight', () => {
  it('goes when the drag leaves the panel, also from one of its children', () => {
    expect(dragLeft(panel, {} as Node)).toBe(true);
    expect(dragLeft(panel, null)).toBe(true); // out of the window
    expect(dragLeft(panel, child)).toBe(false);
    expect(dragLeft(panel, panel as Node)).toBe(false);
  });
});
