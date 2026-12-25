// A command that fails leaves the documents as they were (rollback.ts), and a concurrent command touches none.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { runSandboxed } from '../../agentTools/scriptSandbox';
import type { AgentToolsService } from '../agent/service';
import { minecraftApp, testApp, type TestApp } from '../minecraft/testing';
import { linkLocation, parseTextureLocation, type TextureLibraryService, type TextureLink } from '../textureLibrary';
import { scriptTimings } from './agentScript';
import { commands } from './index';
import { defineCommand, runCommand, updateDocState, type AnyCommand, type CommandContext } from './registry';
import { runCommandOn } from './targeting';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));

/** A PNG header of 16 x 16; `tag` makes images differ. */
function png(tag: number): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, 16);
  new DataView(bytes.buffer).setUint32(20, 16);
  bytes.set([8, 6, 0, 0, 0, tag, 0, 0, 0], 24);
  return Buffer.from(bytes).toString('base64');
}

/** Just enough of the texture library to add and refresh textures; `broken` locations fail to read. */
function library() {
  const files = new Map<string, string>();
  const baselines = new Map<string, string>();
  const broken = new Set<string>();
  const held = new Map<string, { reached: () => void; released: Promise<void> }>();
  /** Makes the next reads of `location` wait, then fail. */
  const hold = (location: string) => {
    let reached = () => {};
    let fail = () => {};
    const pending = new Promise<void>((resolve) => (reached = resolve));
    held.set(location, { reached: () => reached(), released: new Promise<void>((resolve) => (fail = resolve)) });
    broken.add(location);
    return { pending, fail: () => fail() };
  };
  const put = (location: string, data: string) => files.set(linkLocation(parseTextureLocation(location)), data);
  const service = {
    config: async () => ({ project: null, config: { textures: { defaultNamespace: 'minecraft', defaultFolder: 'block' } } }),
    entries: async () => [...new Set([...files.keys(), ...broken])].map((location) => ({ location })),
    read: async (link: TextureLink) => {
      const location = linkLocation(link);
      const wait = held.get(location);
      wait?.reached();
      await wait?.released;
      if (broken.has(location)) throw new Error(`cannot read ${location}`);
      const data = files.get(location);
      if (data === undefined) return null;
      baselines.set(location, data);
      return { data, entry: { width: 16, height: 16, readOnly: false } };
    },
    baseline: (location: string) => baselines.get(location),
    markOutdated: () => {},
    isMarkedOutdated: () => false,
    clearOutdated: () => {},
  } as unknown as TextureLibraryService;
  return { service, put, broken, hold };
}

/** A command that changes something, waits a turn and then fails. */
function failing(change: (ctx: CommandContext) => void, extra: Partial<AnyCommand> = {}): AnyCommand {
  return defineCommand({
    id: 'test.fail',
    title: 'Fail',
    description: 'fails',
    params: z.object({}),
    async run(ctx) {
      change(ctx);
      await Promise.resolve();
      throw new Error('boom');
    },
    ...extra,
  });
}

const addDocument = (ctx: CommandContext) => {
  const def = byId.get('document.new')!;
  def.run(ctx, def.params.parse({ name: 'Made by the command' }));
};
const change = (ctx: CommandContext) => updateDocState(ctx, (s) => ({ ...s, selection: ['changed'] }));
const activeDocOf = (t: TestApp) => t.app().docs[t.app().activeDocId];

async function withRock() {
  const lib = library();
  lib.put('minecraft:block/rock', png(1));
  return lib;
}

describe('a command that fails', () => {
  it('leaves a Minecraft document as it was when the object to texture does not exist', async () => {
    const t = await minecraftApp({}, { textureLibrary: (await withRock()).service });
    const before = t.app();
    await expect(t.run('texture.add_from_library', { location: 'block/rock', objects: ['does-not-exist'] })).rejects.toThrow(/does-not-exist/);
    expect(t.app()).toEqual(before);
    expect(activeDocOf(t)).toBe(before.docs[before.activeDocId]);
  });

  it('also takes back a material change made before the failure', async () => {
    const t = testApp({ textureLibrary: (await withRock()).service });
    const material = (await t.run('material.create', { name: 'Stone' })).id;
    const before = activeDocOf(t);
    await expect(t.run('texture.add_from_library', { location: 'block/rock', materialId: material, objects: ['does-not-exist'] })).rejects.toThrow(/does-not-exist/);
    expect(activeDocOf(t)).toBe(before);
  });

  it('is rolled back after an await, too', async () => {
    const t = testApp();
    const before = t.app();
    await expect(runCommand(failing(change), t.ctx, {})).rejects.toThrow('boom');
    expect(t.app()).toEqual(before);
  });

  it('is rolled back in a background document, leaving the visible tab', async () => {
    const t = await minecraftApp({}, { textureLibrary: (await withRock()).service });
    const background = t.app().activeDocId;
    await t.run('document.new', { name: 'Visible' });
    const before = t.app();
    await expect(runCommandOn(byId.get('texture.add_from_library')!, t.ctx, { location: 'block/rock', objects: ['does-not-exist'] }, background)).rejects.toThrow(/does-not-exist/);
    expect(t.app()).toEqual(before);
    expect(t.app().docs[background]).toBe(before.docs[background]);
  });

  it('closes the document it created and shows the previous one again', async () => {
    const t = testApp();
    const before = t.app();
    const command = failing((ctx) => {
      change(ctx);
      addDocument(ctx);
    });
    await expect(runCommand(command, t.ctx, {})).rejects.toThrow('boom');
    expect(t.app()).toEqual(before);
  });

  it('closes the document it created for a call on a background document', async () => {
    const t = testApp();
    const background = t.app().activeDocId;
    await t.run('document.new', { name: 'Visible' });
    const before = t.app();
    await expect(runCommandOn(failing(addDocument), t.ctx, {}, background)).rejects.toThrow('boom');
    expect(t.app()).toEqual(before);
  });

  it('leaves a document that was changed by others since its last write, unsaved, and restores the rest', async () => {
    const t = testApp();
    const shared = t.app().activeDocId;
    await t.run('document.new', { name: 'Only the command' });
    const alone = activeDocOf(t);
    const promise = runCommand(
      failing((ctx) => {
        change(ctx);
        ctx.set((app) => ({ ...app, activeDocId: shared }));
        change(ctx);
      }),
      t.ctx,
      {},
    );
    t.ctx.set((app) => ({ ...app, docs: { ...app.docs, [shared]: { ...app.docs[shared], name: 'Renamed meanwhile' } } }));
    await expect(promise).rejects.toThrow('boom');
    expect(t.app().docs[shared]).toMatchObject({ name: 'Renamed meanwhile', dirty: true, state: { selection: ['changed'] } });
    expect(t.app().docs[alone.id]).toBe(alone);
  });

  it('keeps a document it created, unsaved, if others changed it since', async () => {
    const t = testApp();
    const promise = runCommand(failing(addDocument), t.ctx, {});
    const made = t.app().activeDocId;
    await t.run('scene.add_primitive', { type: 'cube' });
    await expect(promise).rejects.toThrow('boom');
    expect(t.app().docs[made]).toMatchObject({ dirty: true });
    expect(t.app().activeDocId).toBe(made);
  });

  it('keeps what a refresh already took from the files, so that saving cannot write old pixels back', async () => {
    const lib = library();
    lib.put('minecraft:block/a', png(1));
    lib.put('minecraft:block/b', png(2));
    const t = await minecraftApp({}, { textureLibrary: lib.service });
    const a = (await t.run('texture.add_from_library', { location: 'block/a' })).id;
    await t.run('texture.add_from_library', { location: 'block/b' });
    lib.put('minecraft:block/a', png(3));
    lib.broken.add('minecraft:block/b');
    await expect(t.run('library.refresh', {})).rejects.toThrow(/cannot read/);
    expect(t.state().textures[a].data).toBe(png(3));
  });
});

describe('a failing script', () => {
  const runJs: NonNullable<AgentToolsService['runJs']> = (code, args, handler) => runSandboxed(code, args, handler, () => {});
  const agent = { runJs } as unknown as AgentToolsService;

  it('closes the documents it opened', async () => {
    const t = testApp({ agent });
    await t.run('scene.add_primitive', { type: 'cube', name: 'Box' });
    await t.run('asset.define', { name: 'Crate', fromIds: ['Box'] });
    const before = t.app();
    await expect(t.run('script.run', { code: `await tessel.execute('asset.open', { asset: 'Crate' }); throw new Error('boom');` })).rejects.toThrow(/boom/);
    expect(t.app().docOrder).toEqual(before.docOrder);
    expect(t.app().activeDocId).toBe(before.activeDocId);
    expect(t.state()).toBe(before.docs[before.activeDocId].state);
  });

  it('does not put old pixels back into another document a script refreshed', async () => {
    const lib = library();
    lib.put('minecraft:block/rock', png(1));
    const t = await minecraftApp({}, { agent, textureLibrary: lib.service });
    const first = t.app().activeDocId;
    const texture = (await t.run('texture.add_from_library', { location: 'block/rock' })).id;
    await t.run('document.new', { name: 'Second', format: 'minecraft_java' });
    await t.run('texture.add_from_library', { location: 'block/rock' });
    lib.put('minecraft:block/rock', png(2));
    await expect(t.run('script.run', { code: `await tessel.execute('library.refresh'); throw new Error('boom');` })).rejects.toThrow(/boom/);
    expect(t.app().docs[first].state.textures[texture].data).toBe(png(2));
  });

  it('takes back a failed command the script caught', async () => {
    const t = testApp({ agent, textureLibrary: (await withRock()).service });
    await t.run('script.run', { code: `try { await tessel.execute('texture.add_from_library', { location: 'block/rock', objects: ['nope'] }); } catch {}` });
    expect(t.state().textures).toEqual({});
  });
});

describe('a failed command does not take back what was written after it', () => {
  /** A Minecraft document with three textures library.link_all can link; reading "b" waits, then fails. */
  async function linking(runJs?: AgentToolsService['runJs']) {
    const lib = library();
    for (const [index, name] of ['a', 'b', 'c'].entries()) lib.put(`minecraft:block/${name}`, png(index + 1));
    const t = await minecraftApp({}, { textureLibrary: lib.service, agent: { runJs } as unknown as AgentToolsService });
    for (const name of ['a', 'b']) await t.run('texture.add', { name, mimeType: 'image/png', data: png(9), width: 16, height: 16 });
    for (const texture of Object.values(t.state().textures)) {
      t.ctx.set((app) => {
        const doc = app.docs[app.activeDocId];
        const textures = { ...doc.state.textures, [texture.id]: { ...texture, namespace: 'minecraft', folder: 'block' } };
        return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures } } } };
      });
    }
    return { t, b: lib.hold('minecraft:block/b') };
  }
  const links = (t: TestApp) => Object.values(t.state().textures).filter((texture) => texture.link).length;
  const cubes = (t: TestApp) => t.state().order.length;
  const sandbox: NonNullable<AgentToolsService['runJs']> = (code, args, handler) => runSandboxed(code, args, handler, () => {});

  it('when the user edits while it is pending', async () => {
    const { t, b } = await linking();
    const promise = t.run('library.link_all');
    await b.pending;
    expect(links(t)).toBe(1);
    await t.run('cuboid.add', {});
    const past = activeDocOf(t).past;
    b.fail();
    await expect(promise).rejects.toThrow(/cannot read/);
    expect(cubes(t)).toBe(1);
    expect(activeDocOf(t).dirty).toBe(true);
    expect(activeDocOf(t).past).toBe(past);
  });

  it('when its script timed out', async () => {
    let script!: Promise<unknown>;
    let timeOut = () => {};
    const { t, b } = await linking((code, args, handler) => {
      script = sandbox(code, args, handler, 0);
      script.catch(() => {});
      return new Promise((_, reject) => (timeOut = () => reject(new Error('timed out'))));
    });
    const run = t.run('script.run', { code: `await tessel.execute('library.link_all');` });
    await b.pending;
    timeOut();
    await expect(run).rejects.toThrow(/timed out/);
    await t.run('cuboid.add', {});
    b.fail();
    await expect(script).rejects.toThrow(/cannot read/);
    expect(cubes(t)).toBe(1);
    expect(activeDocOf(t).dirty).toBe(true);
  });

  it('when its script did not await it', async () => {
    const { t, b } = await linking(sandbox);
    // The script ends with the command still running: it fails and is undone, and the command may not write any more.
    const earlier = scriptTimings.settleMs;
    scriptTimings.settleMs = 20;
    try {
      await expect(t.run('script.run', { code: `tessel.execute('library.link_all').catch(() => {});` })).rejects.toThrow(/still running/);
    } finally {
      scriptTimings.settleMs = earlier;
    }
    await b.pending;
    // The script's rollback has put the document back already.
    expect(links(t)).toBe(0);
    await t.run('cuboid.add', {});
    b.fail();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cubes(t)).toBe(1);
    expect(activeDocOf(t).dirty).toBe(true);
  });

  it('when the same script added cubes while it was pending', async () => {
    const { t, b } = await linking(sandbox);
    const run = t.run('script.run', {
      code: `
        const linking = tessel.execute('library.link_all').catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 10));
        await tessel.execute('cuboid.add', {});
        await tessel.execute('cuboid.add', {});
        await linking;`,
    });
    await b.pending;
    await expect.poll(() => cubes(t)).toBe(2);
    b.fail();
    await run;
    expect(cubes(t)).toBe(2);
    expect(activeDocOf(t).dirty).toBe(true);
  });

  it('when it wrote again on top of what others changed', async () => {
    const t = testApp();
    let resume = () => {};
    const command = defineCommand({
      id: 'test.twice',
      title: 'Twice',
      description: 'writes, waits, writes and fails',
      params: z.object({}),
      async run(ctx) {
        change(ctx);
        await new Promise<void>((resolve) => (resume = resolve));
        change(ctx);
        throw new Error('boom');
      },
    });
    const promise = runCommand(command, t.ctx, {});
    await t.run('scene.add_primitive', { type: 'cube' });
    resume();
    await expect(promise).rejects.toThrow('boom');
    expect(cubes(t)).toBe(1);
  });

  it('but a script still closes a document it opened in which a command failed', async () => {
    const t = testApp({ agent: { runJs: sandbox } as unknown as AgentToolsService, textureLibrary: (await withRock()).service });
    await t.run('scene.add_primitive', { type: 'cube', name: 'Box' });
    await t.run('asset.define', { name: 'Crate', fromIds: ['Box'] });
    const before = t.app();
    const code = `
      await tessel.execute('asset.open', { asset: 'Crate' });
      try { await tessel.execute('texture.add_from_library', { location: 'block/rock', objects: ['nope'] }); } catch {}
      throw new Error('boom');`;
    await expect(t.run('script.run', { code })).rejects.toThrow(/boom/);
    expect(t.app().docOrder).toEqual(before.docOrder);
  });
});

describe('a concurrent command', () => {
  it('is only render.image, which records no history', () => {
    const concurrent = commands.filter((c) => c.concurrent);
    expect(concurrent.map((c) => c.id)).toEqual(['render.image']);
    expect(concurrent[0].history).toBe(false);
  });

  it('does not undo what others changed while it ran and failed', async () => {
    const t = testApp();
    const promise = runCommand(failing(() => {}, { concurrent: true, history: false }), t.ctx, {});
    t.ctx.set((app) => ({ ...app, docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], name: 'Renamed meanwhile' } } }));
    await expect(promise).rejects.toThrow('boom');
    expect(activeDocOf(t).name).toBe('Renamed meanwhile');
  });
});
