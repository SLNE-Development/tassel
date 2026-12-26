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

describe('the user\'s own commands keep their jobs while an agent transaction is open', () => {
  it('a hand-opened transaction makes only the agent\'s calls synchronous', async () => {
    const { id } = (await execute('scene.add_mesh', { name: 'Platte', ...grid(BIG) })) as { id: string };
    await execute('history.begin_transaction', { label: 'by-hand' }, { origin: 'agent' });
    try {
      const own = (await execute('uv.unwrap', { objectId: id, method: 'lscm' })) as { jobId?: string };
      expect(own.jobId).toBe('job-test');
      clearLscmCache();
      const agent = (await execute('uv.unwrap', { objectId: id, method: 'lscm' }, { origin: 'agent' })) as { jobId?: string; charts?: number };
      expect(agent.jobId).toBeUndefined();
      expect(agent.charts).toBe(1);
    } finally {
      await execute('history.rollback_transaction', { label: 'by-hand' }, { origin: 'agent' });
    }
  });
});

describe('inline automatic weights are an undo step (a transaction) and make the document dirty', () => {
  const setup = async () => {
    const armature = ((await execute('armature.create', { name: 'Skelett', bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }, { name: 'Tip', parent: 'Root', connected: true, tail: [0, 2, 0] }] })) as { id: string }).id;
    const mesh = ((await execute('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 2, segments: 8, position: [0, 1, 0] })) as { id: string }).id;
    await execute('skin.bind', { ids: [mesh], armatureId: armature, weights: 'empty' });
    return mesh;
  };
  const weighted = (mesh: string) => state().objects[mesh].mesh.weights?.vertices.every((v) => v.length > 0) ?? false;

  it('in a transaction begun by hand', async () => {
    const mesh = await setup();
    const doc = () => activeDoc(useApp.getState());
    useApp.setState((app) => ({ ...app, docs: { ...app.docs, [doc().id]: { ...doc(), dirty: false } } }));
    const past = doc().past.length;
    await execute('history.begin_transaction', { label: 'by-hand' }, { origin: 'agent' });
    try {
      const result = (await execute('skin.auto_weights', { ids: [mesh] }, { origin: 'agent' })) as { jobId?: string };
      expect(result.jobId).toBeUndefined();
      expect(weighted(mesh)).toBe(true);
      expect(doc().past.length).toBe(past + 1);
      expect(doc().dirty).toBe(true);
    } finally {
      await execute('history.rollback_transaction', { label: 'by-hand' }, { origin: 'agent' });
    }
    expect(weighted(mesh)).toBe(false);
  });

  it('in a script', async () => {
    const mesh = await setup();
    let app: AppState = useApp.getState();
    const ctx: CommandContext = { get: () => app, set: (update) => (app = update(app)), services };
    const lookup = (name: string) => commands.find((c) => c.id.replaceAll('.', '_') === name);
    const session = createScriptSession(ctx, activeDoc(app).id, lookup, { commands: 0, objectsAdded: 0, logs: [] });
    // A script's commands run without steps of their own (script.run, the running command, records the one step), so only the state is checked.
    const result = (await session.host({ op: 'execute', command: 'skin_auto_weights', params: { ids: [mesh] } })) as { jobId?: string };
    expect(result.jobId).toBeUndefined();
    expect(activeDoc(app).state.objects[mesh].mesh.weights?.vertices.every((v) => v.length > 0)).toBe(true);
  });
});

describe('a transaction begun by hand computes automatic weights in the call', () => {
  it('skin.bind automatic gives the weights at once and a rollback takes them back', async () => {
    const started: unknown[] = [];
    services.autoWeights = { start: (request) => (started.push(request), { jobId: 'job-weights' }) };
    try {
      const armature = ((await execute('armature.create', { name: 'Skelett', bones: [{ name: 'Root', head: [0, 0, 0], tail: [0, 1, 0] }, { name: 'Tip', parent: 'Root', connected: true, tail: [0, 2, 0] }] })) as { id: string }).id;
      const mesh = ((await execute('scene.add_primitive', { type: 'cylinder', name: 'Rohr', radius: 0.25, height: 2, segments: 8, position: [0, 1, 0] })) as { id: string }).id;
      await execute('history.begin_transaction', { label: 'by-hand' }, { origin: 'agent' });
      const bound = (await execute('skin.bind', { ids: [mesh], armatureId: armature, weights: 'automatic' }, { origin: 'agent' })) as { jobId?: string };
      expect(bound.jobId).toBeUndefined();
      const vertices = state().objects[mesh].mesh.weights!.vertices;
      expect(vertices.length).toBeGreaterThan(0);
      expect(vertices.every((v) => v.length > 0)).toBe(true);
      await execute('history.rollback_transaction', { label: 'by-hand' }, { origin: 'agent' });
      expect(state().objects[mesh].skin).toBeUndefined();
      expect(started).toHaveLength(0);
    } finally {
      services.autoWeights = null;
    }
  });
});

describe('a transaction begun by hand never starts the job', () => {
  it('unwraps and packs in the call, and a rollback takes the UVs back', async () => {
    const { id } = (await execute('scene.add_mesh', { name: 'Platte', ...grid(BIG) })) as { id: string };
    expect(state().objects[id].mesh.faces.length * 2).toBeGreaterThan(LSCM_SYNC_LIMIT);
    const agent = { origin: 'agent' as const };
    await execute('history.begin_transaction', { label: 'by-hand' }, agent);
    try {
      const result = (await execute('uv.unwrap', { objectId: id, method: 'lscm' }, agent)) as { charts?: number; jobId?: string };
      expect(result.jobId).toBeUndefined();
      expect(result.charts).toBe(1);
      await execute('uv.pack', { objectId: id }, agent);
      expect(state().objects[id].mesh.uvs).toHaveLength(state().objects[id].mesh.faces.length);
      expect(started).toBe(0);
    } finally {
      await execute('history.rollback_transaction', { label: 'by-hand' }, agent);
    }
    expect(state().objects[id].mesh.uvs).toBeUndefined();
    // Nothing is running that could write them later.
    expect(started).toBe(0);
    // Closed again: the same call is a job.
    clearLscmCache();
    expect(((await execute('uv.unwrap', { objectId: id, method: 'lscm' })) as { jobId?: string }).jobId).toBe('job-test');
    expect(started).toBe(1);
  });
});
