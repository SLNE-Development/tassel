// script.run: binding to the start document, no writes after the end, documentId handling.
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { runSandboxed } from '../../agentTools/scriptSandbox';
import type { AgentToolsService } from '../agent/service';
import { activeDoc, addDoc, createAppState, createDoc } from '../state';
import type { AppState } from '../types';
import { createScriptCommands, scriptTimings } from './agentScript';
import { createScriptSession } from '../agent/script';
import { commands } from './index';
import { defineCommand, runCommand, type AnyCommand, type CommandContext } from './registry';
import { sceneCommands } from './scene';
import { runCommandOn } from './targeting';

let release: (() => void) | null = null;

const extra: AnyCommand[] = [
  // Opens (and activates) another document, like asset.open or document.import_java.
  defineCommand({
    id: 'test.open_doc',
    title: 'x',
    description: 'x',
    params: z.object({}),
    history: false,
    run(ctx) {
      const doc = createDoc('Other');
      ctx.set((app) => addDoc(app, doc));
      return { id: doc.id };
    },
  }),
  // Opens and activates another document, then fails: its rollback has to take the tab back too.
  defineCommand({
    id: 'test.open_then_fail',
    title: 'x',
    description: 'x',
    params: z.object({}),
    history: false,
    run(ctx) {
      ctx.set((app) => addDoc(app, createDoc('Half')));
      throw new Error('half done');
    },
  }),
  // Somebody else (the user) works elsewhere while the script runs: edits another tab and opens a new one.
  defineCommand({
    id: 'test.user_activity',
    title: 'x',
    description: 'x',
    params: z.object({}),
    history: false,
    async run() {
      const other = Object.values(app.docs).find((d) => d.name === 'Two')!;
      const add = sceneCommands.find((c) => c.id === 'scene.add_primitive')!;
      await runCommandOn(add, ctx, { type: 'cube', name: 'UserEdit' }, other.id);
      const active = app.activeDocId;
      app = { ...addDoc(app, createDoc('UserNew')), activeDocId: active };
      return { ok: true };
    },
  }),
  // The user closes the tab the script runs in while it works.
  defineCommand({
    id: 'test.close_start',
    title: 'x',
    description: 'x',
    params: z.object({}),
    history: false,
    run() {
      const start = app.docOrder[0];
      const { [start]: _closed, ...docs } = app.docs;
      app = { ...app, docs, docOrder: app.docOrder.filter((id) => id !== start), activeDocId: app.docOrder.find((id) => id !== start)! };
      return { ok: true };
    },
  }),
  // A slow asynchronous command that writes when it finishes, like an import.
  defineCommand({
    id: 'test.slow_add',
    title: 'x',
    description: 'x',
    params: z.object({}),
    history: false,
    async run(ctx) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      const add = sceneCommands.find((c) => c.id === 'scene.add_primitive')!;
      await add.run(ctx, add.params.parse({ type: 'cube', name: 'Late' }));
      return { ok: true };
    },
  }),
];

const all: AnyCommand[] = [...commands, ...extra];
const scriptRun = createScriptCommands(() => all).find((c) => c.id === 'script.run')!;

let app: AppState;
const agent: AgentToolsService = {
  async composeSheet() {
    return '';
  },
  async writePng() {},
  runJs: (code, args, handler, timeoutMs) =>
    Promise.race([
      runSandboxed(code, args, handler, (level, text) => void handler({ op: 'log', level, text })),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`The script did not finish within ${timeoutMs} ms and was stopped`)), timeoutMs)),
    ]),
};
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null, agent },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function runScript(params: Record<string, unknown>): Promise<any> {
  return runCommand(scriptRun, ctx, params);
}

const doc = () => activeDoc(app);
const names = (id: string) => app.docs[id].state.order.map((o) => app.docs[id].state.objects[o].name);

beforeEach(() => {
  app = createAppState();
  release = null;
});

describe('script.run and other documents', () => {
  it('stays in its own document when a command opens another one, and closes it on failure (#124)', async () => {
    const start = doc().id;
    await expect(
      runScript({
        code: `
          await tessel.execute('scene_add_primitive', { type: 'cube', name: 'A' });
          await tessel.execute('test_open_doc');
          await tessel.execute('scene_add_primitive', { type: 'cube', name: 'B' });
          throw new Error('boom');`,
      }),
    ).rejects.toThrow(/boom/);
    expect(app.docOrder).toEqual([start]);
    expect(app.activeDocId).toBe(start);
    expect(names(start)).toEqual([]);
  });

  it('keeps commands in the start document when it succeeds', async () => {
    const start = doc().id;
    await runScript({
      code: `
        await tessel.execute('test_open_doc');
        await tessel.execute('scene_add_primitive', { type: 'cube', name: 'B' });`,
    });
    expect(names(start)).toEqual(['B']);
    expect(app.docOrder).toHaveLength(2);
  });

  it('fails clearly for a documentId that is not the script document (#28)', async () => {
    const other = createDoc('Two');
    app = addDoc(app, other);
    app = { ...app, activeDocId: app.docOrder[0] };
    await expect(runScript({ code: `await tessel.execute('scene_add_primitive', { type: 'cube', documentId: '${other.id}' })` })).rejects.toThrow(/scripts cannot target other documents/);
    expect(names(other.id)).toEqual([]);
    // Its own id is fine.
    await runScript({ code: `await tessel.execute('scene_add_primitive', { type: 'cube', name: 'Own', documentId: '${doc().id}' })` });
    expect(names(doc().id)).toEqual(['Own']);
  });
});

describe('script rollback and the saved state (#123)', () => {
  const save = `const s = await tessel.execute('document_serialize'); await tessel.execute('document_mark_saved', { filePath: 'a.tessel', revision: s.revision });`;
  async function saveDoc(): Promise<void> {
    const { revision } = (await runCommand(all.find((c) => c.id === 'document.serialize')!, ctx, {})) as { revision: string };
    await runCommand(all.find((c) => c.id === 'document.mark_saved')!, ctx, { filePath: 'a.tessel', revision });
  }

  it('leaves the document unsaved when the script saved it before failing', async () => {
    await runCommand(sceneCommands.find((c) => c.id === 'scene.add_primitive')!, ctx, { type: 'cube' });
    await saveDoc();
    expect(doc().dirty).toBe(false);
    const before = doc().state;
    await expect(runScript({ code: `await tessel.execute('scene_add_primitive', { type: 'cube', name: 'B' }); ${save} throw new Error('boom');` })).rejects.toThrow(/boom/);
    expect(doc().state).toBe(before);
    expect(doc().dirty).toBe(true);
  });

  it('leaves the document unsaved when the script saved it for the first time', async () => {
    await expect(runScript({ code: `await tessel.execute('scene_add_primitive', { type: 'cube' }); ${save} throw new Error('boom');` })).rejects.toThrow(/boom/);
    expect(doc().filePath).toBe('a.tessel');
    expect(doc().dirty).toBe(true);
  });

  it('keeps a document open when the user closed the start tab and the script opened one', async () => {
    const start = doc().id;
    await expect(
      runScript({
        code: `await tessel.execute('test_open_doc'); await tessel.execute('test_close_start'); throw new Error('boom');`,
      }),
    ).rejects.toThrow(/closed/);
    expect(app.docs[start]).toBeUndefined();
    expect(app.docOrder).toHaveLength(1);
    expect(app.docs[app.activeDocId]).toBeDefined();
  });
});

describe('script rollback is limited to the script', () => {
  it('keeps edits and documents of somebody else made meanwhile', async () => {
    const start = doc().id;
    app = { ...addDoc(app, createDoc('Two')), activeDocId: start };
    const two = app.docOrder[1];
    await expect(
      runScript({
        code: `await tessel.execute('scene_add_primitive', { type: 'cube', name: 'A' });
          await tessel.execute('test_open_doc');
          await tessel.execute('test_user_activity');
          throw new Error('boom');`,
      }),
    ).rejects.toThrow(/boom/);
    expect(names(start)).toEqual([]);
    expect(names(two)).toEqual(['UserEdit']);
    expect(app.docOrder.map((id) => app.docs[id].name)).toEqual(['Untitled', 'Two', 'UserNew']);
    expect(app.activeDocId).toBe(start);
  });

  it('fails when a command is still running after the script ended', async () => {
    const stats = { commands: 0, objectsAdded: 0, logs: [] };
    const lookup = (name: string) => all.find((c) => c.id.replaceAll('.', '_') === name);
    const session = createScriptSession(ctx, doc().id, lookup, stats);
    void session.host({ op: 'execute', command: 'test_slow_add' }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await session.settle(10)).toBe(false);
    release!();
    await session.settle();
    expect(await session.settle()).toBe(true);
  });
});

describe('script.run with commands it did not await', () => {
  it('fails and rolls back when one is still running at the end', async () => {
    const start = doc().id;
    const earlier = scriptTimings.settleMs;
    scriptTimings.settleMs = 20;
    try {
      await expect(
        runScript({
          code: `await tessel.execute('scene_add_primitive', { type: 'cube', name: 'A' });
            tessel.execute('test_slow_add').catch(() => {});`,
        }),
      ).rejects.toThrow(/did not await were still running[\s\S]*changes were undone/);
    } finally {
      scriptTimings.settleMs = earlier;
    }
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(names(start)).toEqual([]);
  });
});

describe('script.run for a document that is not the visible one', () => {
  it('leaves an open document active when the script opened and activated another one, then failed', async () => {
    const visible = doc().id;
    const target = createDoc('Target');
    app = { ...addDoc(app, target), activeDocId: visible };
    await expect(
      runCommandOn(scriptRun, ctx, { code: `await tessel.execute('test_open_doc'); throw new Error('boom');` }, target.id),
    ).rejects.toThrow(/boom/);
    expect(app.docOrder).toEqual([visible, target.id]);
    expect(app.activeDocId).toBe(visible);
  });
});

describe('script.run and a failed command the script caught', () => {
  it('puts the visible tab back when the command opened and activated a document', async () => {
    const start = doc().id;
    await runScript({ code: `try { await tessel.execute('test_open_then_fail'); } catch {}` });
    expect(app.docOrder).toEqual([start]);
    expect(app.activeDocId).toBe(start);
  });

  it('does the same for a script working in a document that is not the visible one', async () => {
    const visible = doc().id;
    const target = createDoc('Target');
    app = { ...addDoc(app, target), activeDocId: visible };
    await runCommandOn(scriptRun, ctx, { code: `try { await tessel.execute('test_open_then_fail'); } catch {}` }, target.id);
    expect(app.docOrder).toEqual([visible, target.id]);
    expect(app.activeDocId).toBe(visible);
  });
});

describe('script.run after the end (#125)', () => {
  it('does not let a command that is still running change the document after the rollback', async () => {
    const start = doc().id;
    const run = runScript({ code: `await tessel.execute('test_slow_add')`, timeoutMs: 100 });
    const outcome = run.then(
      () => 'ok',
      (e: Error) => e.message,
    );
    // The timeout fires; the command is still waiting. Let it finish while the rollback waits for it.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(release).not.toBeNull();
    release!();
    expect(await outcome).toMatch(/did not finish within 100 ms[\s\S]*|changes were undone/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(names(start)).toEqual([]);
    expect(app.docs[start].past).toHaveLength(0);
  });
});

describe('script session', () => {
  it('rejects writes of a command that outlives the wait for it', async () => {
    const stats = { commands: 0, objectsAdded: 0, logs: [] };
    const lookup = (name: string) => all.find((c) => c.id.replaceAll('.', '_') === name);
    const session = createScriptSession(ctx, doc().id, lookup, stats);
    const pending = session.host({ op: 'execute', command: 'test_slow_add' }).then(
      () => 'ok',
      (e: Error) => e.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    session.end();
    await session.settle(20); // gives up: the command is still running
    release!();
    expect(await pending).toMatch(/can no longer change the document/);
    expect(names(doc().id)).toEqual([]);
    await expect(session.host({ op: 'state' })).rejects.toThrow(/has ended/);
  });
});
