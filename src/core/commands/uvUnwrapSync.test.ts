// A big conformal unwrap is a background job only for a call of its own: scripts and batch transactions get the result in the call.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execute, services, useApp } from '../../app/store';
import { createScriptSession } from '../agent/script';
import { LSCM_SYNC_LIMIT } from '../mesh/lscmJob';
import { clearLscmCache } from '../mesh/lscmCache';
import { activeDoc, createAppState } from '../state';
import type { AppState, DocState } from '../types';
import { commands, commandsById } from './index';
import type { CommandContext } from './registry';

let started = 0;
const standIn = {
  start: () => {
    started++;
    return { jobId: 'job-test' };
  },
};

const grid = (quads: number) => {
  const side = quads + 1;
  const positions: number[] = [];
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) positions.push(i * 0.01, j * 0.01, 0.002 * Math.sin(i * 0.3) * Math.cos(j * 0.2));
  const faces: number[][] = [];
  for (let j = 0; j < quads; j++) for (let i = 0; i < quads; i++) faces.push([j * side + i, j * side + i + 1, (j + 1) * side + i + 1, (j + 1) * side + i]);
  return { positions, faces };
};
const BIG = Math.ceil(Math.sqrt(LSCM_SYNC_LIMIT / 2)) + 1;

beforeEach(() => {
  useApp.setState(createAppState(), true);
  services.uvUnwrap = standIn;
  started = 0;
  clearLscmCache();
});
afterEach(() => {
  services.uvUnwrap = null;
});

const state = (): DocState => activeDoc(useApp.getState()).state;

describe('script.run and batch transactions never start the job', () => {
  it('a script gets the UVs in the call, so uv.pack after uv.unwrap works', async () => {
    const { id } = (await execute('scene.add_mesh', { name: 'Platte', ...grid(BIG) })) as { id: string };
    expect(state().objects[id].mesh.faces.length * 2).toBeGreaterThan(LSCM_SYNC_LIMIT);
    let app: AppState = useApp.getState();
    const ctx: CommandContext = { get: () => app, set: (update) => (app = update(app)), services };
    const lookup = (name: string) => commands.find((c) => c.id.replaceAll('.', '_') === name);
    const session = createScriptSession(ctx, activeDoc(app).id, lookup, { commands: 0, objectsAdded: 0, logs: [] });
    const result = (await session.host({ op: 'execute', command: 'uv_unwrap', params: { objectId: id, method: 'lscm' } })) as { charts?: number; jobId?: string };
    expect(result.jobId).toBeUndefined();
    expect(result.charts).toBe(1);
    await session.host({ op: 'execute', command: 'uv_pack', params: { objectId: id } });
    expect(activeDoc(app).state.objects[id].mesh.uvs).toHaveLength(activeDoc(app).state.objects[id].mesh.faces.length);
    expect(started).toBe(0);
  });

  it('a batch transaction likewise', async () => {
    const { id } = (await execute('scene.add_mesh', { name: 'Platte', ...grid(BIG) })) as { id: string };
    const result = (await execute('uv.unwrap', { objectId: id, method: 'lscm' }, { transaction: 'batch-1' })) as { charts?: number; jobId?: string };
    expect(result.jobId).toBeUndefined();
    expect(result.charts).toBe(1);
    expect(state().objects[id].mesh.uvs).toBeDefined();
    expect(started).toBe(0);
    // Without a transaction the same call is a job.
    clearLscmCache();
    await execute('history.undo');
    expect(((await execute('uv.unwrap', { objectId: id, method: 'lscm' })) as { jobId?: string }).jobId).toBe('job-test');
    expect(started).toBe(1);
    expect(commandsById.has('uv.unwrap')).toBe(true);
  });
});
