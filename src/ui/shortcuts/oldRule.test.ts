// Existing keymaps keep working: the lookup is compared with the rule it replaced, over many keymaps in
// which the user put one action on another action's default key.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { memoryStorage } from './testKit';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
vi.stubGlobal('localStorage', memoryStorage());

let mod: typeof import('../actions');
let keymap: typeof import('../keymap');
let store: typeof import('../../app/store');
let createAppState: (typeof import('../../core/state'))['createAppState'];

beforeAll(async () => {
  mod = await import('../actions');
  keymap = await import('../keymap');
  store = await import('../../app/store');
  ({ createAppState } = await import('../../core/state'));
}, 120_000);

type Mode = 'object' | 'edit';

/** The key press a default combo stands for. */
function press(combo: string) {
  const parts = combo.split('+');
  // "Ctrl++" and "+" are the plus key.
  const name = combo.endsWith('+') ? '+' : parts.pop()!;
  const shift = parts.includes('Shift');
  let [key, code] = [name, ''];
  if (name.startsWith('Numpad')) [key, code] = [name.slice(-1), name];
  else if (/^[A-Z]$/.test(name)) key = shift ? name : name.toLowerCase();
  return { key, code, ctrlKey: parts.includes('Ctrl'), metaKey: false, shiftKey: shift, altKey: parts.includes('Alt') };
}

const sameCombo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The rule before contexts: in list order, a binding of the current mode first, then one for every mode. */
function oldRule(combo: string, mode: Mode, user: { id: string; key: string }): { action?: Action; userCompetes: boolean } {
  const keysOf = (a: Action, keys: readonly string[] | undefined) => (a.id === user.id && keys ? [user.key] : keys);
  // Hold actions did not exist then, and a key press never runs them (they have their own path, holds.test.ts).
  const bindings = mod.actions.filter((a) => !a.hold).flatMap((action) => {
    const own = action.id === user.id ? [user.key] : action.keys;
    const bind = (keys: readonly string[] | undefined, of: Mode | undefined) => (keys ?? []).map((k) => ({ action, k, mode: of }));
    return [...bind(own, action.when ?? (action.editKeys ? 'object' : undefined)), ...bind(keysOf(action, action.editKeys), 'edit')];
  });
  const fits = (of: Mode | undefined) => (b: (typeof bindings)[number]) => b.mode === of && sameCombo(b.k, combo) && mod.isAllowedHere(b.action) && (b.action.available?.() ?? true);
  const inMode = bindings.find(fits(mode));
  const winner = inMode ?? bindings.find(fits(undefined));
  // Whether the user's binding stood in the same group as the winner, so that only the list order decided.
  const userCompetes = !!winner && bindings.some((b) => b.action.id === user.id && fits(winner.mode)(b));
  return { action: winner?.action, userCompetes };
}

/** A small seeded generator, so that a failure can be repeated. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

describe('a stored keymap means what it meant', () => {
  it.each(['free', 'minecraft_java'] as const)('in every work area and mode (%s)', async (format) => {
    store.useApp.setState(createAppState(), true);
    await store.execute('document.new', { format });
    const object = (await store.execute(format === 'free' ? 'scene.add_primitive' : 'cuboid.add', format === 'free' ? { type: 'cube' } : {})) as { id: string };
    const base = store.useApp.getState();
    const doc = base.docs[base.activeDocId];
    const edit = { objectId: object.id, elementMode: 'vertex' as const, vertices: [], edges: [], faces: [] };

    const regular = mod.actions.filter((a) => !a.hold);
    const keyed = regular.filter((a) => a.keys?.length);
    const random = seeded(format === 'free' ? 1 : 2);
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
    const pairs = Array.from({ length: 1500 }, () => ({ id: pick(regular).id, key: pick(pick(keyed).keys!) }));
    // The cases the review found.
    pairs.push({ id: 'file.save_as', key: 'U' }, { id: 'edit.duplicate', key: 'U' });

    const differences: string[] = [];
    for (const workspace of ['modeling', 'uv', 'paint', 'display'] as const) {
      for (const mode of ['object', 'edit'] as const) {
        store.useApp.setState({ ...base, workspace, docs: { ...base.docs, [doc.id]: { ...doc, state: { ...doc.state, edit: mode === 'edit' ? edit : null } } } }, true);
        for (const user of pairs) {
          keymap.setOverrides({ [user.id]: [user.key] });
          const { action: want, userCompetes } = oldRule(user.key, mode, user);
          const got = mod.matchShortcut(press(user.key));
          if (got === want) continue;
          // The one change: the key the user assigned beats a default of the same kind of context.
          const action = mod.actions.find((a) => a.id === user.id)!;
          const assigned = ![...(action.keys ?? []), ...(action.editKeys ?? [])].some((k) => sameCombo(k, user.key));
          // `mode.object` has no `when` (it also leaves the rig modes) but its context is edit mode: the old rule saw an every-mode binding.
          if (got?.id === user.id && assigned && (userCompetes || user.id === 'mode.object')) continue;
          differences.push(`${workspace} ${mode} ${user.id}=${user.key}: ${want?.id} -> ${got?.id}`);
        }
      }
    }
    expect(differences).toEqual([]);
  }, 120_000);
});
