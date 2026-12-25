import { describe, expect, it } from 'vitest';
import { LatestBuild } from './latestBuild';

interface Thing {
  name: string;
  disposed: boolean;
  dispose(): void;
}

function setup() {
  const shown: Thing[] = [];
  const builder = new LatestBuild<Thing>(
    (thing) => shown.push(thing),
    (thing) => shown.splice(shown.indexOf(thing), 1),
  );
  const pending = new Map<string, () => void>();
  const build = (name: string) => () =>
    new Promise<Thing>((resolve) => {
      const thing: Thing = { name, disposed: false, dispose: () => void (thing.disposed = true) };
      pending.set(name, () => resolve(thing));
    });
  const finish = async (name: string) => {
    pending.get(name)?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { builder, shown, build, finish };
}

describe('LatestBuild', () => {
  it('quick slot changes end with the scene of the last slot', async () => {
    const { builder, shown, build, finish } = setup();
    builder.ensure('head', build('head'));
    await finish('head');
    builder.ensure('gui', build('gui'));
    builder.ensure('head', build('head again'));
    await finish('gui');
    expect(shown.map((t) => t.name)).toEqual(['head']);
  });

  it('builds again after a reset, also for the key that was pending', async () => {
    const { builder, shown, build, finish } = setup();
    builder.ensure('head', build('first'));
    builder.reset();
    await finish('first');
    expect(shown).toHaveLength(0);
    builder.ensure('head', build('second'));
    await finish('second');
    expect(shown.map((t) => t.name)).toEqual(['second']);
  });

  it('replaces the shown result by the newer one and disposes it', async () => {
    const { builder, shown, build, finish } = setup();
    builder.ensure('a', build('a'));
    await finish('a');
    const first = shown[0];
    builder.ensure('b', build('b'));
    await finish('b');
    expect(shown.map((t) => t.name)).toEqual(['b']);
    expect(first.disposed).toBe(true);
  });

  it('does not rebuild a failing key on every ask, but after a reset or another key', async () => {
    const errors: unknown[] = [];
    const builder = new LatestBuild<{ dispose(): void }>(() => {}, () => {}, (e) => errors.push(e));
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    let tries = 0;
    const failing = () => {
      tries++;
      return Promise.reject(new Error('no'));
    };
    builder.ensure('a', failing);
    await tick();
    builder.ensure('a', failing);
    builder.ensure('a', failing);
    await tick();
    expect(tries).toBe(1);
    builder.reset();
    builder.ensure('a', failing);
    await tick();
    expect(tries).toBe(2);
    builder.ensure('b', async () => ({ dispose() {} }));
    await tick();
    builder.ensure('a', failing);
    await tick();
    expect(tries).toBe(3);
    expect(errors).toHaveLength(3);
  });

  it('can ask again after a failed build', async () => {
    const errors: unknown[] = [];
    const shown: string[] = [];
    const builder = new LatestBuild<{ dispose(): void }>(() => shown.push('x'), () => {}, (e) => errors.push(e));
    builder.ensure('a', () => Promise.reject(new Error('no')));
    await new Promise((resolve) => setTimeout(resolve, 0));
    builder.reset();
    builder.ensure('a', async () => ({ dispose() {} }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(errors).toHaveLength(1);
    expect(shown).toEqual(['x']);
  });
});
