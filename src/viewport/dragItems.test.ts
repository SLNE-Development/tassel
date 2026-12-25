import { describe, expect, it } from 'vitest';
import { commands } from '../core/commands';
import { runCommand, type CommandContext } from '../core/commands/registry';
import { transformMatrix } from '../core/modifiers/boolean';
import { activeDoc, createAppState } from '../core/state';
import { scaleAbout } from '../core/transformMath';
import type { Transform } from '../core/types';
import { dragItems } from './groupTransform';

let app = createAppState();
const ctx: CommandContext = { get: () => app, set: (u) => { app = u(app); }, services: { viewport: null, exporter: null } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (id: string, params: unknown): Promise<any> => runCommand(commands.find((c) => c.id === id)!, ctx, params);
const objects = () => activeDoc(app).state.objects;

describe('dragItems', () => {
  it('puts a parent and its child where the preview showed them, also mirrored', async () => {
    const a = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const b = (await run('scene.add_primitive', { type: 'cube', position: [2, 0, 0], rotation: [0, 30, 0] })).id as string;
    await run('scene.set_parent', { ids: [b], parentObjectId: a });
    const shown = new Map([a, b].map((id) => [id, objects()[id].transform]));
    const dragged = new Map([...shown].map(([id, t]) => [id, scaleAbout(t, [1, 0, 0], [-1, 1, 1])]));
    await run('scene.set_transform', { items: dragItems(activeDoc(app).state, shown, dragged) });
    for (const [id, t] of dragged) transformMatrix(t as Transform).forEach((v, i) => expect(transformMatrix(objects()[id].transform)[i]).toBeCloseTo(v, 5));
  });

  it('names only what changed otherwise', async () => {
    app = createAppState();
    const a = (await run('scene.add_primitive', { type: 'cube' })).id as string;
    const t = objects()[a].transform;
    expect(dragItems(activeDoc(app).state, new Map([[a, t]]), new Map([[a, { ...t, position: [1, 0, 0] }]]))).toEqual([{ id: a, position: [1, 0, 0] }]);
    expect(dragItems(activeDoc(app).state, new Map([[a, t]]), new Map([[a, { ...t }]]))).toEqual([]);
  });
});
