import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectActiveDoc, selectDocState, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { createImagingService } from '../../imaging/service';
import { MoveDrag } from './moveDrag';

const doc = () => selectActiveDoc(useApp.getState());
const firstUv = () => Object.values(selectDocState(useApp.getState()).objects)[0].mesh!.uvs![0][0];
const pause = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('MoveDrag', () => {
  beforeEach(async () => {
    useApp.setState(createAppState(), true);
    services.imaging = createImagingService();
    const { id } = (await execute('scene.add_primitive', { type: 'cube' })) as { id: string };
    await execute('uv.unwrap', { method: 'smart' });
    await execute('edit.enter', { id });
    await execute('edit.set_element_mode', { mode: 'face' });
    await execute('mesh.select', { indices: [0], action: 'replace' });
  });

  it('stays where it was released while a long command still runs', async () => {
    const start = firstUv();
    const drag = new MoveDrag();
    drag.move(0.1, 0);
    await pause(); // the pointer is held still: nothing is waiting to be applied

    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const blank = services.imaging!.blank;
    vi.spyOn(services.imaging!, 'blank').mockImplementation((...args) => held.then(() => blank(...args)));
    const long = execute('paint.create_texture', { width: 16, height: 16 });

    const past = doc().past.length;
    const done = drag.release();
    drag.move(0.5, 0);
    finish();
    await long;
    await done;
    await pause();
    expect(drag.du).toBe(0.1);
    expect(firstUv()).toBeCloseTo(start + 0.1);
    // The other command's change is untouched: its own step on top of the drag's.
    expect(Object.keys(selectDocState(useApp.getState()).textures)).toHaveLength(1);
    expect(doc().past).toHaveLength(past + 1);
  });

  it('applies a last position that was still waiting when released', async () => {
    const start = firstUv();
    const drag = new MoveDrag();
    drag.move(0.1, 0);
    drag.move(0.2, 0);
    const done = drag.release();
    drag.move(0.5, 0);
    await done;
    await pause();
    expect(firstUv()).toBeCloseTo(start + 0.2);
  });

  it('is one undo step, and none when dragged back to the start', async () => {
    const past = doc().past.length;
    const moved = new MoveDrag();
    moved.move(0.1, 0);
    moved.move(0.2, 0);
    await moved.release();
    expect(doc().past).toHaveLength(past + 1);

    const back = new MoveDrag();
    back.move(0.1, 0);
    back.move(0, 0);
    await back.release();
    expect(doc().past).toHaveLength(past + 1);
  });

  it('does not move a second time when another command changed the document while the pointer was still', async () => {
    const start = firstUv();
    const drag = new MoveDrag();
    drag.move(0.1, 0);
    await pause();
    await execute('material.create', {});
    const past = doc().past.length;
    await drag.release();
    expect(firstUv()).toBeCloseTo(start + 0.1);
    expect(doc().past).toHaveLength(past);
  });

  it('does not move a second time when released while its step is still queued before another command', async () => {
    const start = firstUv();
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const blank = services.imaging!.blank;
    vi.spyOn(services.imaging!, 'blank').mockImplementation((...args) => held.then(() => blank(...args)));
    const long = execute('paint.create_texture', { width: 16, height: 16 });
    const drag = new MoveDrag();
    drag.move(0.1, 0);
    const other = execute('material.create', {});
    const done = drag.release();
    finish();
    await Promise.all([long, other, done]);
    await pause();
    expect(firstUv()).toBeCloseTo(start + 0.1);
  });
});
