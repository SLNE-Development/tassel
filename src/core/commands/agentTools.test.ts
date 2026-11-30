// The agent-tool commands end to end, with a fake viewport and a fake agent service (no DOM).
import { beforeEach, describe, expect, it } from 'vitest';
import { runSandboxed } from '../../agentTools/scriptSandbox';
import { onAgentEvent, type AgentEvent } from '../agent/events';
import { parsePythonLine } from '../agent/script';
import type { AgentToolsService, ComposeRequest } from '../agent/service';
import { box } from '../agent/shapes';
import { activeDoc, createAppState } from '../state';
import type { AppState, ScreenshotOptions, ViewDocument } from '../types';
import { commands } from './index';
import { runCommand, type AnyCommand, type CommandContext } from './registry';

const byId = new Map<string, AnyCommand>(commands.map((c) => [c.id, c]));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let app: AppState;
let shots: { opts: ScreenshotOptions; doc?: ViewDocument }[];
let sheets: ComposeRequest[];
let written: string[];
let events: AgentEvent[];

const agent: AgentToolsService = {
  async composeSheet(request) {
    sheets.push(request);
    return PNG;
  },
  async writePng(path) {
    written.push(path);
  },
  runJs: (code, args, handler) => runSandboxed(code, args, handler, (level, text) => void handler({ op: 'log', level, text })),
  python: {
    info: async () => ({ available: true, executable: 'python', version: 'Python 3.12' }),
    async run(_request, onLine) {
      onLine('{"tool": "scene_add_primitive", "params": {"type": "cube", "name": "Py"}}');
      onLine('hello from python');
      return { exitCode: 0, stderr: '', timedOut: false };
    },
  },
  appInfo: async () => ({ version: '9.9.9', nativeTools: ['batch', 'file_open'] }),
};

const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: {
    viewport: {
      async screenshot(opts: ScreenshotOptions, doc?: ViewDocument) {
        shots.push({ opts, doc });
        const camera = opts.camera ?? { position: [10, 10, 10], target: [0, 0, 0] };
        return {
          base64: PNG,
          width: opts.width,
          height: opts.height,
          backend: 'webgl2',
          views: [{ name: 'v', cameraPosition: camera.position, cameraTarget: camera.target, fov: 40, direction: 'd', imageRight: '+X', imageUp: '+Y', rect: { x: 0, y: 0, width: opts.width, height: opts.height } }],
        };
      },
      getCamera: () => ({ position: [0, 5, 30], target: [0, 0, 0] }),
      setCamera: () => {},
      setView: () => {},
      frame: () => {},
    },
    exporter: null,
    agent,
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  return runCommand(byId.get(id)!, ctx, params);
}

const state = () => activeDoc(app).state;
const doc = () => activeDoc(app);
const house = (name: string, x: number, extra: Record<string, unknown> = {}) => ({ name, ...box(4, 6, 4), position: [x, 0, 0], ...extra });

let unsubscribe: (() => void) | null = null;
beforeEach(() => {
  app = createAppState();
  shots = [];
  sheets = [];
  written = [];
  events = [];
  unsubscribe?.();
  unsubscribe = onAgentEvent((event) => events.push(event));
});

describe('scene.add_meshes / group.sync / scene.upsert_mesh', () => {
  it('adds many meshes as one undo step', async () => {
    const result = await run('scene.add_meshes', { items: [house('A', 0), house('B', 10)] });
    expect(result.count).toBe(2);
    expect(doc().past).toHaveLength(1);
    expect(state().order.map((id) => state().objects[id].name)).toEqual(['A', 'B']);
  });

  it('syncs a group and reports the counts the UI shows', async () => {
    await run('group.sync', { groupId: 'Stadt', objects: [house('A', 0), house('B', 10), house('C', 20)] });
    expect(Object.values(state().groups).map((g) => g.name)).toEqual(['Stadt']);
    const result = await run('group.sync', { groupId: 'Stadt', objects: [house('A', 0), house('B', 11), house('D', 30)] });
    expect(result).toMatchObject({ changed: 1, unchanged: 1, added: 1, removed: 1, name: 'Stadt' });
    expect(events.filter((e) => e.type === 'sync').at(-1)).toMatchObject({ changed: 1, unchanged: 1, added: 1, removed: 1, groupName: 'Stadt' });
    const pastBefore = doc().past.length;
    await run('group.sync', { groupId: 'Stadt', objects: [house('A', 0), house('B', 11), house('D', 30)] });
    expect(doc().past).toHaveLength(pastBefore);
  });

  it('upserts by name', async () => {
    expect((await run('scene.upsert_mesh', house('K', 0))).status).toBe('added');
    expect((await run('scene.upsert_mesh', house('K', 0))).status).toBe('unchanged');
    expect((await run('scene.upsert_mesh', house('K', 1))).status).toBe('changed');
  });
});

describe('scene.query, scene.raycast rays, anim.evaluate filters', () => {
  beforeEach(async () => {
    await run('scene.add_meshes', { items: [house('A', 0, { meta: { kind: 'building' } }), house('B', 50), house('C', 100, { visible: false })] });
  });

  it('queries by region, filter and fields', async () => {
    const result = await run('scene.query', { inside: { box: { min: [-10, -1, -10], max: [60, 10, 10] } }, fields: ['name', 'center', 'meta'] });
    expect(result.total).toBe(2);
    expect(result.objects[0]).toEqual({ name: 'A', center: [0, 3, 0], meta: { kind: 'building' } });
    expect((await run('scene.query', { where: { kind: 'building' } })).objects.map((o: { name: string }) => o.name)).toEqual(['A']);
    expect((await run('scene.query', { where: { visible: false } })).total).toBe(1);
  });

  it('casts many rays at once', async () => {
    const result = await run('scene.raycast', {
      rays: [
        { origin: [0, 20, 0], direction: [0, -1, 0] },
        { origin: [25, 20, 0], direction: [0, -1, 0] },
        { origin: [100, 20, 0], direction: [0, -1, 0] },
      ],
    });
    expect(result.results.map((r: { hit: boolean; name?: string }) => (r.hit ? r.name : null))).toEqual(['A', null, null]);
    expect(result.results[0].point).toEqual([0, 6, 0]);
    expect(result).toMatchObject({ hits: 1, misses: 2 });
    await expect(run('scene.raycast', {})).rejects.toThrow(/origin and direction/);
  });

  it('filters anim.evaluate samples by visibility and region', async () => {
    const ids = state().order;
    const result = await run('anim.evaluate', { frame: 0, ids, where: { visible: true }, inside: { sphere: { center: [0, 0, 0], radius: 10 } } });
    expect(result.samples[0].objects.map((o: { name: string }) => o.name)).toEqual(['A']);
    expect(result.total).toBe(3);
  });
});

describe('scene.check', () => {
  it('returns findings with cameras and tells the check panel', async () => {
    await run('scene.add_meshes', { items: [house('Hover', 0, { position: [0, 5, 0] })] });
    const result = await run('scene.check', { rules: ['floating'] });
    expect(result.counts).toEqual({ floating: 1 });
    expect(result.findings[0]).toMatchObject({ rule: 'floating', name: 'Hover' });
    expect(result.findings[0].camera.fov).toBe(40);
    expect(events.find((e) => e.type === 'check')).toBeTruthy();
  });
});

describe('view.screenshot contact sheets, view.survey, view.visible_objects', () => {
  beforeEach(async () => {
    await run('group.sync', { groupId: 'Nord', objects: [house('A', 0)] });
    await run('group.sync', { groupId: 'Süd', objects: [house('B', 40)] });
  });

  it('puts several frames and views on one labelled sheet and saves it', async () => {
    const result = await run('view.screenshot', { width: 800, height: 600, views: ['front', 'top'], frames: [0, 10], highlight: ['A'], annotate: true, saveTo: 'C:/out/sheet.png' });
    expect(shots).toHaveLength(4);
    expect(shots.every((s) => s.opts.offscreen && s.doc?.state.selection.length === 1)).toBe(true);
    expect(sheets[0].tiles.map((t) => t.label)).toEqual(['front | frame 0', 'top | frame 0', 'front | frame 10', 'top | frame 10']);
    expect(sheets[0].tiles.some((t) => (t.annotations ?? []).some((a) => a.text === 'Nord'))).toBe(true);
    expect(written).toEqual(['C:/out/sheet.png']);
    expect(result.path).toBe('C:/out/sheet.png');
    expect(result.image).toBeUndefined();
    await expect(run('view.screenshot', { saveTo: 'C:/out/sheet.jpg' })).rejects.toThrow(/\.png/);
    await expect(run('view.screenshot', { frames: [0, 1], labels: ['one'] })).rejects.toThrow(/labels/);
  });

  it('keeps the old single-picture path without the new options', async () => {
    const result = await run('view.screenshot', { width: 320, height: 240 });
    expect(result.image.base64).toBe(PNG);
    expect(sheets).toHaveLength(0);
  });

  it('surveys an aerial grid and every group, writes the sheets and fills the gallery', async () => {
    const result = await run('view.survey', { cell: 25, saveTo: 'C:\\survey' });
    const aerial = result.aerial.length;
    expect(aerial).toBeGreaterThan(0);
    expect(result.groups.map((g: { label: string }) => g.label)).toEqual(['Nord SE', 'Nord NW', 'Süd SE', 'Süd NW']);
    expect(shots).toHaveLength(aerial + 4);
    expect(written[0]).toBe('C:\\survey\\survey-aerial-1.png');
    expect(written.at(-1)).toBe('C:\\survey\\survey-groups-1.png');
    const gallery = events.find((e) => e.type === 'gallery');
    expect(gallery && gallery.type === 'gallery' && gallery.images.length).toBe(written.length);
  });

  it('tells which objects a camera sees and how much of the picture', async () => {
    const result = await run('view.visible_objects', { camera: { position: [0, 3, 20], target: [0, 3, 0], fov: 40 }, columns: 40 });
    expect(result.objects[0].name).toBe('A');
    expect(result.objects[0].share).toBeGreaterThan(0.05);
    expect(result.objects.map((o: { name: string }) => o.name)).not.toContain('B');
    expect(result.background).toBeGreaterThan(0.5);
  });
});

describe('script.run', () => {
  it('builds 1,000 houses from a script well within 5 seconds, as one undo step', async () => {
    const started = Date.now();
    const result = await run('script.run', {
      code: `
        for (let i = 0; i < 1000; i++) {
          const h = 6 + (i % 4) * 3;
          tessel.addMesh({ name: 'Haus ' + i, ...tessel.prism([[0, 0], [0, 8], [10, 8], [10, 0]], h), position: [(i % 40) * 14, 0, Math.floor(i / 40) * 12], meta: { kind: 'building' } });
        }
        console.log('queued');
        const s = await tessel.state();
        return s.objects.length;
      `,
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result).toMatchObject({ ok: true, result: 1000, objectsAdded: 1000 });
    expect(result.logs).toEqual([{ level: 'log', text: 'queued' }]);
    expect(doc().past).toHaveLength(1);
    expect(state().order).toHaveLength(1000);
  });

  it('runs commands and reads results', async () => {
    const result = await run('script.run', {
      code: `const cube = await tessel.execute('scene_add_primitive', { type: 'cube', name: args.name }); const o = await tessel.getObject(cube.id); return o.name;`,
      args: { name: 'Würfel' },
    });
    expect(result.result).toBe('Würfel');
  });

  it('rolls everything back when the script fails', async () => {
    await expect(run('script.run', { code: `tessel.addMesh({ name: 'x', ...tessel.box(1, 1, 1) }); await tessel.flush(); console.log('before'); throw new Error('boom');` })).rejects.toThrow(
      /changes were undone: boom[\s\S]*before/,
    );
    expect(state().order).toHaveLength(0);
    expect(doc().past).toHaveLength(0);
    await expect(run('script.run', { code: `await tessel.execute('history.undo')` })).rejects.toThrow(/cannot be run from a script/);
    await expect(run('script.run', { code: `await tessel.execute('script.run', { code: '' })` })).rejects.toThrow(/cannot be run from a script/);
  });

  it('shadows the global scope', async () => {
    const result = await run('script.run', { code: `return [typeof self, typeof globalThis, typeof postMessage];` });
    expect(result.result).toEqual(['undefined', 'undefined', 'undefined']);
  });

  it('runs Python command lines in order', async () => {
    const result = await run('script.run', { language: 'python', code: 'print(1)' });
    expect(result).toMatchObject({ ok: true, commands: 1, objectsAdded: 1 });
    expect(result.logs).toEqual([{ level: 'log', text: 'hello from python' }]);
    expect(state().objects[state().order[0]].name).toBe('Py');
  });

  it('parses NDJSON lines', () => {
    expect(parsePythonLine('{"tool": "scene_add_mesh", "params": {"name": "a"}}')).toEqual({ kind: 'command', command: 'scene_add_mesh', params: { name: 'a' } });
    expect(parsePythonLine('{"command": "scene.select_all"}\r')).toEqual({ kind: 'command', command: 'scene.select_all', params: {} });
    expect(parsePythonLine('{not json}')).toEqual({ kind: 'log', text: '{not json}' });
    expect(parsePythonLine('plain')).toEqual({ kind: 'log', text: 'plain' });
  });
});

describe('app.capabilities and app.validate_commands references', () => {
  it('lists tools, features and the version', async () => {
    const result = await run('app.capabilities');
    expect(result.version).toBe('9.9.9');
    expect(result.tools).toContain('view_survey');
    expect(result.tools).toContain('batch');
    expect(result.features).toMatchObject({ scriptJs: true, scriptPython: true, pythonVersion: 'Python 3.12', contactSheets: true });
  });

  it('checks references in validate_commands', async () => {
    const result = await run('app.validate_commands', {
      commands: [
        { command: 'scene_add_mesh', params: { name: 'Haus', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] } },
        { command: 'scene_set_visible', params: { ids: ['Haus', 'Kirche*'], visible: false } },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([{ index: 1, message: expect.stringContaining('"Kirche*" matches no object') }]);
    expect((await run('app.validate_commands', { commands: [{ command: 'scene.select', params: { ids: ['nope'] } }], references: 'off' })).valid).toBe(true);
  });
});
