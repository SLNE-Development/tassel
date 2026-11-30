import { beforeEach, describe, expect, it } from 'vitest';
import { parseProject, serializeProject } from '../project';
import { activeDoc, createAppState } from '../state';
import { eulerMatrix } from '../transformMath';
import type { AppState, DocState } from '../types';
import { animCommands } from './anim';
import { documentCommands } from './document';
import { runCommand, type AnyCommand, type CommandContext } from './registry';
import { sceneCommands } from './scene';
import { worldCommands } from './world';

const byId = new Map<string, AnyCommand>([...documentCommands, ...sceneCommands, ...animCommands, ...worldCommands].map((c) => [c.id, c]));

let app: AppState;
const ctx: CommandContext = {
  get: () => app,
  set: (update) => {
    app = update(app);
  },
  services: { viewport: null, exporter: null },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  const def = byId.get(id);
  if (!def) throw new Error(`Unknown command ${id}`);
  return runCommand(def, ctx, params);
}

const state = (): DocState => activeDoc(app).state;
const generated = (kind?: string) => state().order.map((id) => state().objects[id]).filter((o) => o.meta?.source === 'world' && (!kind || o.meta.kind === kind));

const river = { kind: 'river', id: 'fluss', path: [[480, -400], [520, -100], [480, 200], [520, 500]], width: 30, depth: 3, bank: 'boeschung' };

/** The acceptance network: curve, roundabout, T junction, bridge over the river, motorway junction, dead ends. */
const network = {
  nodes: [
    { id: 'A', x: -200, z: 0 },
    { id: 'B', x: 0, z: 0, kind: 'roundabout', radius: 16 },
    { id: 'F', x: 0, z: -200 },
    { id: 'C', x: 200, z: 100 },
    { id: 'G', x: 200, z: 300 },
    { id: 'D', x: 1000, z: 0 },
    { id: 'M1', x: 1000, z: -600, kind: 'open' },
    { id: 'M2', x: 1000, z: 600, kind: 'open' },
    { id: 'E', x: 1300, z: 0 },
  ],
  edges: [
    { from: 'A', to: 'B', profile: 'anlieger' },
    { from: 'B', to: 'F', profile: 'anlieger' },
    { from: 'B', to: 'C', profile: 'sammel', curve: { control: [120, 0] } },
    { from: 'C', to: 'G', profile: 'sammel' },
    { from: 'C', to: 'D', profile: 'haupt' },
    { from: 'M1', to: 'D', profile: 'autobahn' },
    { from: 'D', to: 'M2', profile: 'autobahn' },
    { from: 'D', to: 'E', profile: 'haupt' },
  ],
};

beforeEach(() => {
  app = createAppState();
});

describe('world commands', () => {
  it('builds a network with curve, roundabout, motorway junction and a 6 m bridge in one call, without open ends', async () => {
    await run('water.add', river);
    const result = await run('road.network_set', network);
    const types = Object.fromEntries(result.nodes.map((n: { id: string; type: string }) => [n.id, n.type]));
    expect(types).toMatchObject({ A: 'end', B: 'roundabout', C: 'junction', D: 'motorway', E: 'end', F: 'end', G: 'end', M1: 'open', M2: 'open' });
    for (const id of ['A', 'E', 'F', 'G']) expect(result.nodes.find((n: { id: string }) => n.id === id).turningCircleRadius).toBeGreaterThan(0);
    const cd = result.edges.find((e: { id: string }) => e.id === 'C-D');
    expect(cd.bridges).toHaveLength(1);
    expect(cd.bridges[0].over).toEqual(['fluss']);
    expect(cd.bridges[0].clearance).toBeCloseTo(6);
    expect(result.ramps).toBe(4);
    expect(result.issues).toEqual([]);
    expect((await run('road.check')).ok).toBe(true);
    expect(generated('bridge').length).toBeGreaterThan(0);
    expect(generated('marking').some((o) => o.meta?.part === 'zebra')).toBe(true);
    expect(generated('road').some((o) => o.meta?.part === 'roundabout')).toBe(true);
    expect(generated('road').filter((o) => o.meta?.part === 'turning_circle')).toHaveLength(4);
    // Everything generated lives in the world group and is tagged.
    const groupIds = new Set(generated().map((o) => o.groupId));
    for (const g of groupIds) expect(g === 'world' || state().groups[g!]?.parentId === 'world').toBe(true);
    expect(generated().every((o) => o.meta?.generated === true)).toBe(true);
    expect(await run('road.is_connected', { a: 'A', b: 'E' })).toMatchObject({ connected: true, route: ['A', 'B', 'C', 'D', 'E'] });
  });

  it('regenerates on every change and undoes in one step', async () => {
    await run('road.network_set', network);
    const before = generated().length;
    await run('water.add', river);
    const overWater = () => generated('bridge').filter((o) => o.meta?.over === 'fluss');
    expect(overWater().length).toBeGreaterThan(0);
    expect(generated().length).toBeGreaterThan(before);
    await run('history.undo');
    expect(overWater()).toHaveLength(0);
    expect(generated().length).toBe(before);
  });

  it('makes a curved river with embankments and flags a house placed in it', async () => {
    await run('terrain.create', { size: 600, resolution: 60, height: 2 });
    const added = await run('water.add', river);
    expect(added.level).toBeCloseTo(1.5);
    expect(generated('water').map((o) => o.meta?.part).sort()).toEqual(['banks', 'surface']);
    const bed = await run('terrain.height_at', { x: 480, z: -400 });
    expect(bed.water).toMatchObject({ id: 'fluss', kind: 'river' });
    expect(bed.height).toBeLessThan(bed.ground);
    const house = await run('scene.add_primitive', { type: 'cube', name: 'Haus', position: [480, 1, -400] });
    await run('scene.add_primitive', { type: 'cube', name: 'Trocken', position: [100, 3, 100] });
    const check = await run('world.check');
    expect(check.ok).toBe(false);
    expect(check.inWater).toEqual([{ id: house.id, name: 'Haus', water: { water: 'fluss', part: 'center' } }]);
    const snap = await run('world.snap_to_terrain', { ids: ['Trocken'] });
    expect(snap.objects[0].moved).toBeCloseTo(0);
    const rejected = await run('world.snap_to_terrain', { ids: ['Haus'], rejectWater: true });
    expect(rejected.warnings[0]).toContain('water');
    expect(rejected.objects[0].moved).toBe(0);
  });

  it('flags building blocks in water and builds blocks with courtyards', async () => {
    await run('water.add', { kind: 'lake', id: 'see', polygon: [[0, 0], [50, 0], [50, 50], [0, 50]], depth: 3 });
    const dry = await run('building.block', { polygon: [[100, 0], [160, 0], [160, 50], [100, 50]], floors: 5, roof: 'hip', facadeStyle: 'gruenderzeit' });
    expect(dry.warnings).toBeUndefined();
    expect(dry.objects.map((o: { part: string }) => o.part)).toEqual(expect.arrayContaining(['walls', 'roof', 'windows', 'doors']));
    const wet = await run('building.block', { polygon: [[40, 10], [90, 10], [90, 60], [40, 60]] });
    expect(wet.warnings[0]).toContain('water');
    expect((await run('world.check')).blocksInWater).toEqual([{ block: wet.id, water: 'see' }]);
  });

  it('paints terrain layers into separate surface objects', async () => {
    await run('terrain.create', { size: 100, resolution: 20 });
    expect(generated('terrain')).toHaveLength(1);
    await run('terrain.paint', { mode: 'layer', center: [0, 0], radius: 20, layer: 'acker' });
    expect(generated('terrain').map((o) => o.meta?.layer).sort()).toEqual(['acker', 'gras']);
    await run('terrain.paint', { mode: 'height', path: [[0, 0], [10, 0]], radius: 15, strength: 2 });
    expect((await run('terrain.height_at', { x: 0, z: 0 })).ground).toBeGreaterThan(2);
  });

  it('lets vehicles follow the road in their lane', async () => {
    await run('road.network_set', {
      nodes: [{ id: 'a', x: 0, z: 0, kind: 'open' }, { id: 'b', x: 200, z: 0, kind: 'open' }],
      edges: [{ from: 'a', to: 'b', profile: 'sammel' }],
    });
    const car = await run('scene.add_primitive', { type: 'cube', name: 'Auto', position: [0, 1, 0] });
    const result = await run('anim.follow_road', { ids: [car.id], route: ['a', 'b'], speed: 10 });
    expect(result.length).toBeCloseTo(200, 0);
    const fps = state().animation!.fps;
    expect(result.toFrame).toBe(Math.round(20 * fps));
    const track = state().animation!.tracks[car.id];
    const last = track.position![track.position!.length - 1].value;
    expect(last[0]).toBeCloseTo(200, 0);
    // Right lane of a 7 m road: 1.75 m to the right (+z) of travel along +x; the cube's bottom on the road.
    expect(last[2]).toBeCloseTo(1.75, 1);
    expect(last[1]).toBeCloseTo(1.05, 2);
    expect(track.rotation![0].value[1]).toBeCloseTo(0);
    const back = await run('anim.follow_road', { ids: [car.id], route: ['b', 'a'], speed: 10, from: result.toFrame + 1 });
    const rot = state().animation!.tracks[car.id].rotation!;
    // Facing -x now: the unit's +x axis points along -x.
    const m = eulerMatrix(rot[rot.length - 1].value);
    expect(m[0]).toBeCloseTo(-1);
    expect(back.edges).toEqual(['a-b']);
  });

  it('edits the network node by node and keeps the world in the project file', async () => {
    await run('road.add_node', { x: 0, z: 0 });
    const second = await run('road.add_node', { x: 80, z: 0, connectTo: 'n1', profile: 'anlieger' });
    expect(second.edgeId).toBe('n1-n2');
    await run('road.update_node', { id: 'n2', x: 100, z: 20 });
    await run('road.update_edge', { id: 'n1-n2', curve: { arc: 10 } });
    expect((await run('road.network_get')).edges[0]).toMatchObject({ id: 'n1-n2', profile: 'anlieger', curve: { arc: 10 } });
    await run('terrain.create', { size: 200, resolution: 8 });
    const nearest = await run('road.nearest', { x: 50, z: -20 });
    expect(nearest.edgeId).toBe('n1-n2');

    const loaded = parseProject(serializeProject(activeDoc(app)));
    expect(loaded.state.world).toEqual(state().world);
    const roadObject = Object.values(loaded.state.objects).find((o) => o.meta?.kind === 'road');
    expect(roadObject?.meta?.generated).toBe(true);

    await run('road.remove_node', { id: 'n2' });
    expect((await run('road.network_get')).edges).toEqual([]);
    await run('world.clear');
    expect(state().world).toBeUndefined();
    expect(generated()).toHaveLength(0);
    expect(state().groups.world).toBeUndefined();
  });

  it('rejects networks with unknown nodes', async () => {
    await expect(run('road.network_set', { nodes: [{ id: 'a', x: 0, z: 0 }], edges: [{ from: 'a', to: 'b' }] })).rejects.toThrow(/unknown node "b"/);
  });
});
