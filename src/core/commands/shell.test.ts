import { beforeEach, describe, expect, it } from 'vitest';
import { activeDoc, createAppState } from '../state';
import type { AppState } from '../types';
import { compareVersions } from '../update';
import { clipboardCommands } from './clipboard';
import { documentCommands } from './document';
import { jobCommands } from './jobs';
import { runCommand, type AnyCommand, type CommandContext } from './registry';
import { sceneCommands } from './scene';
import { runCommandOn } from './targeting';
import { materialCommands } from './material';
import { transactionCommands } from './transaction';
import { jobService, useJobs } from '../../app/jobs';

const byId = new Map<string, AnyCommand>([...documentCommands, ...sceneCommands, ...materialCommands, ...clipboardCommands, ...transactionCommands, ...jobCommands].map((c) => [c.id, c]));

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null, jobs: jobService },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  const def = byId.get(id);
  if (!def) throw new Error(`Unknown command ${id}`);
  return runCommand(def, ctx, params);
}

const doc = () => activeDoc(app);

/** A command of a transaction batch, as the backend marks it. */
const inBatch = (label: string, id: string, params: object) => runCommandOn(byId.get(id)!, ctx, { ...params, batchTransaction: label });

beforeEach(() => {
  app = createAppState();
  useJobs.setState({ jobs: [] });
});

describe('locked documents', () => {
  it('locks a new document for the agent and unlocks it again', async () => {
    const created = await run('document.new', { name: 'Stadt', locked: true, activate: false });
    expect(created.locked).toBe(true);
    expect(app.docs[created.id].locked?.by).toBe('agent');
    const listed = await run('document.list');
    expect(listed.documents.find((d: { id: string }) => d.id === created.id).locked).toBe(true);
    await run('document.lock', { id: created.id, locked: false });
    expect(app.docs[created.id].locked).toBeUndefined();
    await run('document.lock', { id: created.id, note: 'Batch 3/5' });
    expect(app.docs[created.id].locked?.note).toBe('Batch 3/5');
  });

  it('opens a project locked', async () => {
    const json = (await run('document.serialize')).json;
    const opened = await run('document.load', { json, locked: true });
    expect(app.docs[opened.id].locked).toBeDefined();
  });
});

describe('batch transactions', () => {
  it('folds every change into one undo step on commit', async () => {
    await run('scene.add_primitive', { type: 'cube' });
    const pastBefore = doc().past.length;
    await run('history.begin_transaction', { label: 't1' });
    for (let i = 0; i < 5; i++) await inBatch('t1', 'scene.add_primitive', { type: 'uv_sphere' });
    expect(doc().past.length).toBe(pastBefore + 5);
    await run('history.commit_transaction', { label: 't1' });
    expect(doc().past.length).toBe(pastBefore + 1);
    expect(doc().state.order).toHaveLength(6);
    expect(doc().step.command).toBe('history.commit_transaction');
  });

  it('puts the document back on rollback', async () => {
    await run('scene.add_primitive', { type: 'cube' });
    const before = doc().state;
    await run('history.begin_transaction', { label: 't2' });
    await inBatch('t2', 'scene.add_primitive', { type: 'uv_sphere' });
    await run('history.rollback_transaction', { label: 't2' });
    expect(doc().state).toBe(before);
    await expect(run('history.commit_transaction', { label: 't2' })).rejects.toThrow(/No transaction/);
  });
});

describe('copy and paste between documents', () => {
  it('copies objects with their material into another document', async () => {
    const source = doc().id;
    const material = await run('material.create', { name: 'Ziegel', baseColor: '#aa3311' });
    const cube = await run('scene.add_primitive', { type: 'cube', name: 'Haus', materialId: material.id });
    await run('scene.add_primitive', { type: 'uv_sphere', name: 'Baum' });
    await run('document.new', { name: 'Ziel' });
    const pasted = await run('scene.paste_from', { fromDocumentId: source, ids: [cube.id], offset: [1, 0, 0] });
    expect(pasted.objects.map((o: { name: string }) => o.name)).toEqual(['Haus']);
    const target = doc().state;
    const copy = target.objects[target.order[0]];
    expect(copy.transform.position[0]).toBeCloseTo(app.docs[source].state.objects[cube.id].transform.position[0] + 1);
    expect(target.materials[copy.materialId!].name).toBe('Ziegel');
    expect(target.selection).toEqual([copy.id]);
  });
});

describe('jobs over MCP', () => {
  it('lists, reports and cancels jobs', async () => {
    let cancelled = false;
    const job = jobService.start({ kind: 'render', title: 'render_image', total: 10, origin: 'agent', cancel: () => (cancelled = true) });
    job.progress(5);
    const list = await run('jobs.list', { status: ['running'] });
    expect(list.jobs).toHaveLength(1);
    expect((await run('job.status', { jobId: job.id })).percent).toBe(50);
    await run('job.cancel', { jobId: job.id });
    expect(cancelled).toBe(true);
    await expect(run('job.status', { jobId: 'nope' })).rejects.toThrow(/no job/);
  });
});

describe('versions', () => {
  it('compares dotted versions with pre-releases', () => {
    expect(compareVersions('0.10.0', '0.9.3')).toBe(1);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-beta.2', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1);
    expect(compareVersions('0.2.1', '0.3.0')).toBe(-1);
  });
});
