import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const desktop = vi.hoisted(() => ({ on: true, invoke: vi.fn(), save: vi.fn(), notifyError: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => desktop.on, invoke: desktop.invoke }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: desktop.save, open: vi.fn() }));
vi.mock('../toast', () => ({ notifyError: desktop.notifyError, notifyInfo: vi.fn(), notifySuccess: vi.fn() }));

let savePalette: (typeof import('./pixelActions'))['savePalette'];

beforeAll(async () => {
  await import('../actions');
  ({ savePalette } = await import('./pixelActions'));
}, 60_000);

beforeEach(() => {
  desktop.on = true;
  vi.clearAllMocks();
});

const colors = ['#ff0000', '#00ff00'];
const written = () => desktop.invoke.mock.calls.map(([command, args]) => [command, args.path]);

describe('saving a palette', () => {
  it('asks where to and writes the file there', async () => {
    desktop.save.mockResolvedValue('C:/art/mine.gpl');
    await savePalette(colors, 'gpl');
    expect(desktop.save).toHaveBeenCalledWith({ defaultPath: 'palette.gpl', filters: [{ name: 'GIMP (.gpl)', extensions: ['gpl'] }] });
    expect(written()).toEqual([['write_palette_file', 'C:/art/mine.gpl']]);
    expect(desktop.invoke.mock.calls[0][1].contents).toContain('GIMP Palette');
  });

  it('appends a missing extension and keeps one that is there in any case', async () => {
    desktop.save.mockResolvedValue('C:/art/mine');
    await savePalette(colors, 'hex');
    desktop.save.mockResolvedValue('C:/art/OTHER.TXT');
    await savePalette(colors, 'txt');
    expect(written()).toEqual([
      ['write_palette_file', 'C:/art/mine.hex'],
      ['write_palette_file', 'C:/art/OTHER.TXT'],
    ]);
  });

  it('does nothing when the dialog is cancelled', async () => {
    desktop.save.mockResolvedValue(null);
    await savePalette(colors, 'gpl');
    expect(desktop.invoke).not.toHaveBeenCalled();
    expect(desktop.notifyError).not.toHaveBeenCalled();
  });

  it('shows a failed write as a toast', async () => {
    desktop.save.mockResolvedValue('C:/art/mine.gpl');
    desktop.invoke.mockRejectedValue('disk full');
    await savePalette(colors, 'gpl');
    expect(desktop.notifyError).toHaveBeenCalledWith('disk full');
  });

  it('downloads the file in the browser', async () => {
    desktop.on = false;
    const link = { href: '', download: '', click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => link });
    await savePalette(colors, 'hex');
    expect(link.click).toHaveBeenCalled();
    expect(link.download).toBe('palette.hex');
    expect(desktop.save).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
