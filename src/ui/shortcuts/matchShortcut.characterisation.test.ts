// What the default shortcuts ran before contexts, presets and new triggers came in. The table was
// generated from that code; a change here is a change of behaviour and has to be named.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { expected } from './matchShortcut.expected';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const formats = ['free', 'minecraft_java'] as const;
const workspaces = ['modeling', 'uv', 'paint', 'display'] as const;
const modes = ['object', 'edit'] as const;
const paintable = [false, true] as const;

/** The key press a default combo stands for. */
function press(combo: string): KeyboardEvent {
  const parts = combo.split('+');
  const name = parts.pop()!;
  const shift = parts.includes('Shift');
  const codes: Record<string, [string, string]> = {
    ' ': [' ', 'Space'],
    '[': ['[', 'BracketLeft'],
    ']': [']', 'BracketRight'],
    ',': [',', 'Comma'],
    '?': ['?', 'Minus'],
    NumpadDecimal: ['.', 'NumpadDecimal'],
    NumpadAdd: ['+', 'NumpadAdd'],
    NumpadSubtract: ['-', 'NumpadSubtract'],
  };
  let [key, code] = codes[name] ?? [name, name];
  if (/^[A-Z]$/.test(name)) [key, code] = [shift ? name : name.toLowerCase(), `Key${name}`];
  else if (/^\d$/.test(name)) code = `Digit${name}`;
  else if (/^Numpad\d$/.test(name)) key = name.slice(-1);
  return { key, code, ctrlKey: parts.includes('Ctrl'), metaKey: false, shiftKey: shift || name === '?', altKey: parts.includes('Alt') } as KeyboardEvent;
}

describe('default shortcuts in every situation', () => {
  const actual = new Map<string, string[]>();
  const offered = new Set<string>();

  beforeAll(async () => {
    const { matchShortcut } = await import('../actions');
    const { execute, useApp } = await import('../../app/store');
    const { createAppState } = await import('../../core/state');
    for (const format of formats) {
      for (const painted of paintable) {
        useApp.setState(createAppState(), true);
        await execute('document.new', { format });
        const object = (await execute(format === 'free' ? 'scene.add_primitive' : 'cuboid.add', format === 'free' ? { type: 'cube' } : {})) as { id: string };
        // Painting needs UVs.
        if (format === 'free') await execute('uv.unwrap', { objectId: object.id, method: 'box' });
        // A material on the object, without a texture or with one. Put into the state directly: creating a
        // texture needs the imaging service, and Minecraft has no material commands.
        const app = useApp.getState();
        const doc = app.docs[app.activeDocId];
        const texture = { id: 'texture', name: 'Paint', mimeType: 'image/png' as const, data: '', width: 16, height: 16 };
        const material = { id: 'material', name: 'Paint', baseColor: '#ffffff', metallic: 0, roughness: 1, emissive: '#000000', emissiveStrength: 1, normalScale: 1, maps: painted ? { baseColor: texture.id } : {} };
        const objects = { ...doc.state.objects, [object.id]: { ...doc.state.objects[object.id], materialId: material.id } };
        const state = { ...doc.state, objects, materials: { [material.id]: material }, textures: painted ? { [texture.id]: texture } : {} };
        useApp.setState({ ...app, docs: { ...app.docs, [doc.id]: { ...doc, state } } }, true);
        const base = useApp.getState();
        for (const workspace of workspaces) {
          for (const mode of modes) {
            const doc = base.docs[base.activeDocId];
            const id = Object.keys(doc.state.objects)[0];
            const edit = mode === 'edit' ? { objectId: id, elementMode: 'vertex' as const, vertices: [], edges: [], faces: [] } : null;
            useApp.setState({ ...base, workspace, docs: { ...base.docs, [doc.id]: { ...doc, state: { ...doc.state, edit } } } }, true);
            const { getAction, isAvailable } = await import('../actions');
            // Asked in object mode: edit mode has no paint target.
            if (mode === 'object' && workspace === 'paint') offered.add(`${painted ? 'painted' : 'bare'} ${format} ${isAvailable(getAction('paint.create_texture'))}`);
            const situation = `${format} ${painted ? 'painted' : 'bare'} ${workspace} ${mode}`;
            actual.set(
              situation,
              Object.keys(expected.keys).map((combo) => matchShortcut(press(combo))?.id ?? '-'),
            );
          }
        }
      }
    }
  }, 120_000);

  it('covers every situation', () => {
    expect(actual.size).toBe(formats.length * paintable.length * workspaces.length * modes.length);
  });

  it('has both a paint target that lacks a texture and one that has it', () => {
    expect([...offered]).toEqual(['bare free true', 'painted free false', 'bare minecraft_java false', 'painted minecraft_java false']);
  });

  it('covers every default key', async () => {
    const { actions } = await import('../actions');
    const keys = new Set(actions.flatMap((a) => [...(a.keys ?? []), ...(a.editKeys ?? [])]));
    // Actions added later may bring new keys; none of the old ones may get lost.
    expect(Object.keys(expected.keys).filter((k) => !keys.has(k))).toEqual([]);
  });

  it('runs what it always ran', () => {
    const situations = [...actual.keys()];
    Object.entries(expected.keys).forEach(([combo, [ids, pattern]], row) => {
      const names = ids.split(' ');
      const want = Object.fromEntries(situations.map((s, i) => [s, names[Number.parseInt(pattern[i], 36)]]));
      const got = Object.fromEntries(situations.map((s) => [s, actual.get(s)![row]]));
      expect(got, combo).toEqual(want);
    });
  });
});
