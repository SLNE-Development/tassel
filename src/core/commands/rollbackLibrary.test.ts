// A library file that changed during a batch is not overwritten with the older pixels that a rollback, a failed
// script or an undone batch bring back: what a document knows of the file does not depend on its history (#123).
import { beforeEach, describe, expect, it } from 'vitest';
import { runSandboxed } from '../../agentTools/scriptSandbox';
import type { AgentToolsService } from '../agent/service';
import { FakeLibrary, png } from '../libraryTesting';
import { minecraftApp, type TestApp } from '../minecraft/testing';

const location = 'surf_textures:block/rock';
const ROCK = png(16, 16, 1);
const NEW = png(16, 16, 5);

let lib: FakeLibrary;
const file = () => lib.files.get(location)!.data;
const runJs: NonNullable<AgentToolsService['runJs']> = (code, args, handler) => runSandboxed(code, args, handler, () => {});

/** A Minecraft document with the library texture and a step after it. */
async function open(): Promise<{ t: TestApp; id: string }> {
  const t = await minecraftApp({}, { textureLibrary: lib, agent: { runJs } as unknown as AgentToolsService });
  const id = (await t.run('texture.add_from_library', { location })).id as string;
  await t.run('cuboid.add', { from: [0, 0, 0], to: [16, 16, 16] });
  return { t, id };
}

/** The batch overwrites the library file with NEW, which also updates the document's linked texture. */
const importNew = (t: TestApp) => t.run('library.import', { name: 'rock', data: NEW, overwrite: true });

beforeEach(() => {
  lib = new FakeLibrary();
  lib.put(location, ROCK);
});

describe('saving after a batch changed the library file', () => {
  it('does not write the old pixels back after the transaction was rolled back', async () => {
    const { t, id } = await open();
    await t.run('history.begin_transaction', { label: 'tx' });
    await importNew(t);
    expect(t.state().textures[id].data).toBe(NEW);
    await t.run('history.rollback_transaction', { label: 'tx' });
    expect(t.state().textures[id].data).toBe(ROCK);
    await t.run('document.mark_saved', {});
    expect(file()).toBe(NEW);
    await t.run('document.mark_saved', {});
    expect(file()).toBe(NEW);
  });

  it('does not write the old pixels back after a script failed and its changes were undone', async () => {
    const { t, id } = await open();
    const code = `await tessel.execute('library.import', { name: 'rock', data: ${JSON.stringify(NEW)}, overwrite: true }); throw new Error('boom');`;
    await expect(t.run('script.run', { code })).rejects.toThrow(/boom/);
    expect(file()).toBe(NEW);
    expect(t.state().textures[id].data).toBe(ROCK);
    await t.run('document.mark_saved', {});
    expect(file()).toBe(NEW);
  });

  it('does not write the old pixels back after a committed batch was undone', async () => {
    const { t, id } = await open();
    await t.run('history.begin_transaction', { label: 'tx' });
    await importNew(t);
    await t.run('history.commit_transaction', { label: 'tx' });
    await t.run('history.undo', {});
    expect(t.state().textures[id].data).toBe(ROCK);
    await t.run('document.mark_saved', {});
    expect(file()).toBe(NEW);
    // Redoing the batch shows the new file, which has nothing to write.
    await t.run('history.redo', {});
    expect(t.state().textures[id].data).toBe(NEW);
    expect((await t.run('document.mark_saved', {})).library).toBeUndefined();
    expect(file()).toBe(NEW);
  });
});
