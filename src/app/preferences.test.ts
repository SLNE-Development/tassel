import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const OLD = 'tessel.preferences';
const NEW = 'tessel.preferences.v2';

/** Just enough of a page for the module: storage, the root element and the system's colour scheme. */
function page(stored: Record<string, string> = {}, systemDark = true) {
  const storage = new Map(Object.entries(stored));
  const variables = new Map<string, string>();
  let onSystem = () => {};
  const media = {
    matches: systemDark,
    addEventListener: (_: string, listener: () => void) => {
      onSystem = listener;
    },
  };
  const root = { dataset: {} as Record<string, string>, lang: '', style: { setProperty: (n: string, v: string) => variables.set(n, v) } as Record<string, any> };
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) });
  vi.stubGlobal('window', { matchMedia: () => media });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('light') ? !systemDark : systemDark }));
  vi.stubGlobal('document', { documentElement: root });
  const flip = () => {
    media.matches = !media.matches;
    onSystem();
  };
  return { storage, variables, root, flip };
}

async function start() {
  vi.resetModules();
  const preferences = await import('./preferences');
  const { useApp, execute } = await import('./store');
  preferences.initPreferences();
  return { ...preferences, useApp, execute };
}

afterEach(() => vi.unstubAllGlobals());

describe('stored preferences', () => {
  it('leaves the old key exactly as it was, so a downgrade finds it', async () => {
    const old = '{"theme":"light","accentColor":"#e9b949",  "language":"en"}';
    const { storage } = page({ [OLD]: old });
    const { execute, useApp } = await start();
    expect(useApp.getState().preferences).toMatchObject({ theme: 'slate_light', language: 'en' });
    await execute('preferences.set', { theme: 'midnight' });
    await execute('preferences.reset');
    expect(storage.get(OLD)).toBe(old);
    expect(JSON.parse(storage.get(NEW)!)).toMatchObject({ theme: 'workbench' });
  });

  it('writes nothing under the old key on a fresh install', async () => {
    const { storage } = page();
    const { execute } = await start();
    await execute('preferences.set', { theme: 'slate' });
    expect(storage.has(OLD)).toBe(false);
  });

  it('prefers the new key and migrates only without it', async () => {
    page({ [OLD]: '{"theme":"light"}', [NEW]: '{"theme":"midnight"}' });
    const { useApp } = await start();
    expect(useApp.getState().preferences.theme).toBe('midnight');
  });

  it('puts the theme, the density and the font on the page', async () => {
    const { variables, root } = page({ [NEW]: '{"theme":"slate_light","density":"compact","motion":"off"}' });
    await start();
    expect(Object.fromEntries(variables)).toMatchObject({ '--ink': '#d9d8cf', '--line-strong': '#b3b2a6', '--row-height': '24px', '--corner': '4px' });
    expect(root.dataset).toEqual({ theme: 'light', motion: 'off' });
  });

  it('tells listeners when a colour changes: another theme, an edit of the own one, the system', async () => {
    const { flip } = page();
    const { execute, onAppearanceChange } = await start();
    const listener = vi.fn();
    onAppearanceChange(listener);
    await execute('preferences.set', { uiScale: 1 });
    expect(listener).not.toHaveBeenCalled();
    const made = (await execute('preferences.theme_save', { name: 'Mine' })) as { id: string };
    await execute('preferences.set', { theme: made.id });
    const before = listener.mock.calls.length;
    await execute('preferences.theme_save', { id: made.id, colors: { viewport: '#101010' } });
    expect(listener.mock.calls.length).toBe(before + 1);
    await execute('preferences.set', { theme: 'system' });
    const system = listener.mock.calls.length;
    flip();
    expect(listener.mock.calls.length).toBe(system + 1);
  });
});

describe('first paint (index.html)', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync('index.html', 'utf8'))![1];
  const paint = () => new Function(script)();

  const rows = [{}, { theme: 'dark', accentColor: '#e9b949' }, { theme: 'dark', accentColor: '#5fb5a3' }, { theme: 'light' }, { theme: 'light', accentColor: '#5fb5a3' }, { theme: 'system' }, { theme: 'system', accentColor: '#5fb5a3' }];

  it.each(rows.flatMap((raw) => [true, false].map((dark) => [JSON.stringify(raw), dark] as const)))('before the first start with themes: %s, system dark %s', async (old, dark) => {
    const { root } = page({ [OLD]: old }, dark);
    paint();
    const early = { background: root.style.background, theme: root.dataset.theme };
    const { getAppearance } = await start();
    expect(early).toEqual({ background: getAppearance().colors.ink, theme: getAppearance().base });
  });

  it.each([true, false])('after it, from what the app wrote (system dark %s)', async (dark) => {
    const first = page({ [NEW]: '{"theme":"system","systemDarkTheme":"midnight","systemLightTheme":"slate_light"}' }, !dark);
    await start();
    const again = page(Object.fromEntries(first.storage), dark);
    paint();
    expect(again.root.style.background).toBe(dark ? '#0a0d14' : '#d9d8cf');
  });
});
