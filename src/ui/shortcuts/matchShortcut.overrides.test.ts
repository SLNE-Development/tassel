// The same for stored keymaps, with reassigned keys and emptied lists. Generated from the code before
// contexts came in, like the table of the default keys.
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const workspaces = ['modeling', 'uv', 'paint', 'display'] as const;

/** Stored keymap, key pressed, then what runs in object and edit mode, work area by work area. */
const rows: [Record<string, string[]>, string, string][] = [
  [{ 'file.save_as': ['U'] }, 'U', 'file.save_as file.save_as file.save_as file.save_as file.save_as file.save_as file.save_as file.save_as'],
  [{ 'edit.duplicate': ['U'] }, 'U', 'edit.duplicate uv.unwrap_menu edit.duplicate uv.unwrap_menu edit.duplicate uv.unwrap_menu edit.duplicate uv.unwrap_menu'],
  [{ 'mesh.extrude': ['U'] }, 'U', 'uv.unwrap_menu mesh.extrude uv.unwrap_menu mesh.extrude uv.unwrap_menu mesh.extrude uv.unwrap_menu mesh.extrude'],
  // The one change: the user's key now beats the default one in the UV work area.
  [{ 'uv.fit': ['U'] }, 'U', 'uv.unwrap_menu uv.unwrap_menu uv.fit uv.fit uv.unwrap_menu uv.unwrap_menu uv.unwrap_menu uv.unwrap_menu'],
  [{ 'file.new': ['X'] }, 'X', 'edit.delete mesh.delete edit.delete mesh.delete edit.delete mesh.delete edit.delete mesh.delete'],
  [{ 'file.save': ['Ctrl+R'] }, 'Ctrl+R', 'file.save mesh.loop_cut file.save mesh.loop_cut file.save mesh.loop_cut file.save mesh.loop_cut'],
  [{ 'edit.delete': [] }, 'X', '- mesh.delete - mesh.delete - mesh.delete - mesh.delete'],
  [{ 'edit.delete': [] }, 'Delete', '- mesh.delete - mesh.delete - mesh.delete - mesh.delete'],
  [{ 'mesh.loop_cut': [] }, 'Ctrl+R', 'render.open render.open render.open render.open render.open render.open render.open render.open'],
  [{ 'uv.unwrap_menu': [] }, 'U', '- - - - - - - -'],
  [{ 'view.frame': [] }, 'NumpadDecimal', '- - - - - - - -'],
  [{ 'paint.size_up': [] }, ']', '- - - - - - - -'],
];

function press(combo: string) {
  const parts = combo.split('+');
  const name = parts.pop()!;
  let [key, code] = [name, ''];
  if (name === 'NumpadDecimal') [key, code] = ['.', name];
  else if (/^[A-Z]$/.test(name)) key = name.toLowerCase();
  return { key, code, ctrlKey: parts.includes('Ctrl'), metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent;
}

describe('stored keymaps in every work area and mode', () => {
  const actual: string[] = [];

  beforeAll(async () => {
    const { matchShortcut } = await import('../actions');
    const { setActionKeys, resetKeymap } = await import('../keymap');
    const { execute, useApp } = await import('../../app/store');
    const { createAppState } = await import('../../core/state');
    useApp.setState(createAppState(), true);
    await execute('document.new', { format: 'free' });
    const { id } = (await execute('scene.add_primitive', { type: 'cube' })) as { id: string };
    const base = useApp.getState();
    const doc = base.docs[base.activeDocId];
    for (const [overrides, combo] of rows) {
      resetKeymap();
      for (const [action, keys] of Object.entries(overrides)) setActionKeys(action, keys);
      const ran: string[] = [];
      for (const workspace of workspaces) {
        for (const edit of [null, { objectId: id, elementMode: 'vertex' as const, vertices: [], edges: [], faces: [] }]) {
          useApp.setState({ ...base, workspace, docs: { ...base.docs, [doc.id]: { ...doc, state: { ...doc.state, edit } } } }, true);
          ran.push(matchShortcut(press(combo))?.id ?? '-');
        }
      }
      actual.push(ran.join(' '));
    }
    resetKeymap();
  }, 120_000);

  it('run what they always ran', () => {
    rows.forEach(([overrides, combo, want], i) => expect(actual[i], `${JSON.stringify(overrides)} ${combo}`).toBe(want));
  });
});
