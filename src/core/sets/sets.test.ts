import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cameraAt } from '../animation';
import { commandsById } from '../commands';
import { runCommand, type CommandContext } from '../commands/registry';
import { initManifold } from '../modifiers/boolean';
import { createPrimitive } from '../mesh/primitives';
import { parseProject, serializeProject } from '../project';
import { renderSettingsOf } from '../render';
import { activeDoc, createAppState, createDoc, emptyDocState } from '../state';
import type { AppState, DocState, SceneObject } from '../types';
import { composeTransform, ownerId, sceneAt, SET_CHILD_SEPARATOR, shotAt } from './compose';
import { setLibrary, setNameFromPath } from './library';
import { applySetParams, evaluateCondition, resolveParams, unknownParams } from './params';
import { planZoomChain, resolveAnchor, setExtentMeters } from './zoomChain';

let app: AppState;
const ctx = {
  get: () => app,
  set: (update: (app: AppState) => AppState) => {
    app = update(app);
  },
  services: {},
} as unknown as CommandContext;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(id: string, params?: unknown): Promise<any> {
  const def = commandsById.get(id);
  if (!def) throw new Error(`Unknown command ${id}`);
  return runCommand(def, ctx, params);
}

const state = (): DocState => activeDoc(app).state;

beforeAll(() => initManifold());
beforeEach(() => {
  app = createAppState();
  setLibrary.clear();
  setLibrary.reader = null;
});
afterEach(() => setLibrary.clear());

/** Builds a set in a new tab through the commands and puts it into the library as if saved at `path`. */
async function makeSet(path: string, build: () => Promise<void>): Promise<DocState> {
  const before = app.activeDocId;
  await run('set.new', { name: setNameFromPath(path) });
  await build();
  const set = state();
  setLibrary.put(path, setNameFromPath(path), set);
  app = { ...app, activeDocId: before };
  return set;
}

describe('parameter conditions', () => {
  const params = { gerodeteRegionen: ['Sauerland', 'Eifel'], markierung: 'Paragrafingen', anzahl: 3, nacht: false, leer: '' };

  it('evaluates truthiness, comparisons and list membership', () => {
    expect(evaluateCondition('gerodeteRegionen', params)).toBe(true);
    expect(evaluateCondition('leer', params)).toBe(false);
    expect(evaluateCondition('!nacht', params)).toBe(true);
    expect(evaluateCondition('markierung == Paragrafingen', params)).toBe(true);
    expect(evaluateCondition('markierung == "Paragrafingen"', params)).toBe(true);
    expect(evaluateCondition('markierung != Paragrafingen', params)).toBe(false);
    expect(evaluateCondition('anzahl >= 3', params)).toBe(true);
    expect(evaluateCondition('anzahl > 3', params)).toBe(false);
    expect(evaluateCondition('gerodeteRegionen has Eifel', params)).toBe(true);
    expect(evaluateCondition('!gerodeteRegionen has Harz', params)).toBe(true);
    expect(evaluateCondition('unbekannt', params)).toBe(false);
  });

  it('combines clauses (&& binds tighter than ||) and reads $meta values', () => {
    expect(evaluateCondition('nacht || anzahl == 3 && markierung', params)).toBe(true);
    expect(evaluateCondition('nacht && anzahl == 3 || leer', params)).toBe(false);
    expect(evaluateCondition('gerodeteRegionen has $region', params, { region: 'Sauerland' })).toBe(true);
    expect(evaluateCondition('gerodeteRegionen has $region', params, { region: 'Harz' })).toBe(false);
  });

  it('merges inclusion values over the defaults and finds undeclared names', () => {
    const defs = [
      { name: 'gerodeteRegionen', type: 'list' as const, default: [] },
      { name: 'markierung', type: 'string' as const, default: '' },
    ];
    expect(resolveParams(defs, { markierung: 'X' })).toEqual({ gerodeteRegionen: [], markierung: 'X' });
    expect(unknownParams('markierung == a && !foo || bar has x', defs)).toEqual(['foo', 'bar']);
  });
});

describe('set parameter rules', () => {
  const object = (id: string, meta?: SceneObject['meta']): SceneObject => ({
    id,
    name: id,
    visible: true,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    mesh: { positions: [], faces: [] },
    modifiers: [],
    smooth: false,
    groupId: null,
    materialId: null,
    ...(meta ? { meta } : {}),
  });
  const base: DocState = {
    ...emptyDocState,
    objects: {
      eiche: object('eiche', { region: 'Sauerland', kind: 'tree', hideIf: 'gerodeteRegionen has $region' }),
      buche: object('buche', { region: 'Eifel', kind: 'tree', hideIf: 'gerodeteRegionen has $region' }),
      stadt: object('stadt', { colorIf: 'markierung == Paragrafingen', color: '#ff0000', raiseIf: 'markierung == Paragrafingen', raise: 2 }),
      pin: object('pin', { showIf: 'markierung' }),
    },
    order: ['eiche', 'buche', 'stadt', 'pin'],
  };

  it('hides, colours, lifts and shows objects by their meta conditions', () => {
    const shown = applySetParams(base, { gerodeteRegionen: ['Sauerland'], markierung: 'Paragrafingen' });
    expect(shown.objects.eiche.visible).toBe(false);
    expect(shown.objects.buche).toBe(base.objects.buche);
    expect(shown.objects.stadt.transform.position).toEqual([0, 2, 0]);
    expect(shown.materials[shown.objects.stadt.materialId!].baseColor).toBe('#ff0000');
    expect(shown.objects.pin).toBe(base.objects.pin);
    const plain = applySetParams(base, { gerodeteRegionen: [], markierung: '' });
    expect(plain.objects.pin.visible).toBe(false);
    expect(plain.objects.stadt).toBe(base.objects.stadt);
  });

  it('applies set-wide rules to objects matched by meta or ids', () => {
    const rules = [
      { when: 'nacht', meta: { kind: 'tree' }, action: 'color' as const, value: '#112233' },
      { when: '!nacht', ids: ['pin'], action: 'hide' as const },
    ];
    const night = applySetParams(base, { nacht: true, markierung: 'x' }, rules);
    expect(night.objects.eiche.materialId).toBe('param-color-112233');
    expect(night.objects.buche.materialId).toBe('param-color-112233');
    expect(night.objects.pin.visible).toBe(true);
    const day = applySetParams(base, { nacht: false, markierung: 'x' }, rules);
    expect(day.objects.pin.visible).toBe(false);
    expect(applySetParams(base, { markierung: 'x', nacht: false }, [])).toBe(base);
  });
});

describe('set inclusions', () => {
  it('composes transforms like a parent does', () => {
    const t = composeTransform({ position: [10, 0, 0], rotation: [0, 90, 0], scale: [2, 2, 2] }, { position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    expect(t.position.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([10, 0, -2]);
    expect(t.rotation).toEqual([0, 90, 0]);
    expect(t.scale).toEqual([2, 2, 2]);
  });

  it('shows the set content in the including document, with parameters, without copying it', async () => {
    await makeSet('C:/sets/Karte.tessel', async () => {
      await run('scene.add_primitive', { type: 'cube', name: 'Sauerland', position: [1, 0, 0] });
      await run('set.set_meta', { ids: ['Sauerland'], meta: { region: 'Sauerland', hideIf: 'gerodeteRegionen has $region' } });
      await run('set.define_param', { name: 'gerodeteRegionen', type: 'list' });
      await run('material.create', { name: 'Grün', baseColor: '#00ff00' });
      await run('material.assign', { ids: ['Sauerland'], materialId: 'Grün' });
    });
    const inserted = await run('set.insert', { path: 'C:/sets/Karte.tessel', position: [100, 0, 0] });
    expect(inserted.params).toEqual({ gerodeteRegionen: [] });
    expect(state().order).toEqual([inserted.id]);
    expect(state().objects[inserted.id].mesh.faces.length).toBe(0);

    const shown = sceneAt(state(), 0);
    const childId = shown.order.find((id) => id.startsWith(`${inserted.id}${SET_CHILD_SEPARATOR}`))!;
    const child = shown.objects[childId];
    expect(child.transform.position).toEqual([101, 0, 0]);
    expect(child.visible).toBe(true);
    expect(shown.materials[child.materialId!].baseColor).toBe('#00ff00');
    expect(ownerId(state(), childId)).toBe(inserted.id);
    // Same input, same output object (playback asks again and again).
    expect(sceneAt(state(), 0)).toBe(shown);

    await run('set.set_params', { id: inserted.id, params: { gerodeteRegionen: ['Sauerland'] } });
    expect(sceneAt(state(), 0).objects[childId].visible).toBe(false);

    // Saving the set again shows the new version everywhere.
    const set = setLibrary.get('c:/sets/karte.tessel')!.state;
    const moved = { ...set, objects: Object.fromEntries(Object.entries(set.objects).map(([id, o]) => [id, { ...o, transform: { ...o.transform, position: [5, 0, 0] as [number, number, number] } }])) };
    setLibrary.put('C:/sets/Karte.tessel', 'Karte', moved);
    expect(sceneAt(state(), 0).objects[childId].transform.position).toEqual([105, 0, 0]);
  });

  it('asks the library for sets that are not loaded and leaves them out until they are', async () => {
    let asked = '';
    setLibrary.reader = async (path) => {
      asked = path;
      throw new Error('missing');
    };
    await expect(run('set.insert', { path: 'C:/nope.tessel' })).rejects.toThrow(/Could not load the set/);
    expect(asked).toBe('C:/nope.tessel');
  });

  it('refuses files that are not sets', async () => {
    const free = createDoc('Frei');
    setLibrary.reader = async () => serializeProject(free);
    await expect(run('set.insert', { path: 'C:/frei.tessel' })).rejects.toThrow(/not a set/);
  });

  it('round-trips sets, inclusions, metadata, particles and set shots through the project file', async () => {
    await run('set.new', { name: 'Stadt' });
    await run('scene.add_primitive', { type: 'cube', name: 'Haus' });
    await run('set.set_meta', { ids: ['Haus'], meta: { kind: 'house', hideIf: 'nacht' } });
    await run('set.define_param', { name: 'nacht', type: 'boolean' });
    await run('set.add_anchor', { name: 'Eiche', position: [1, 2, 3] });
    await run('set.add_camera', { name: 'Totale', position: [0, 10, 10], target: [0, 0, 0] });
    await run('set.add_clip', { name: 'Sturm', from: 0, to: 40 });
    await run('particles.add', { kind: 'laub', rate: 5 });
    const doc = activeDoc(app);
    const parsed = parseProject(serializeProject(doc)).state;
    expect(parsed.format).toBe('set');
    expect(parsed.set).toEqual(doc.state.set);
    const haus = parsed.order.map((id) => parsed.objects[id]).find((o) => o.name === 'Haus')!;
    expect(haus.meta).toEqual({ kind: 'house', hideIf: 'nacht' });
    const leaves = parsed.order.map((id) => parsed.objects[id]).find((o) => o.particles)!;
    expect(leaves.particles!.kind).toBe('laub');
    expect(leaves.particles!.rate).toBe(5);
  });
});

describe('set shots', () => {
  it('cuts from one set into another, each with its own sky and light', async () => {
    await makeSet('C:/sets/Stadt.tessel', async () => {
      await run('scene.add_primitive', { type: 'cube', name: 'Rathaus' });
      await run('render.set_settings', { environment: { preset: 'outdoor' } });
    });
    await makeSet('C:/sets/Karte NRW.tessel', async () => {
      await run('scene.add_primitive', { type: 'plane', name: 'NRW' });
      await run('render.set_settings', { environment: { preset: 'night' }, background: { type: 'color', color: '#000000' } });
      await run('set.add_camera', { name: 'Oben', position: [0, 50, 1], target: [0, 0, 0] });
    });
    await run('set.shot_add', { from: 0, to: 49, path: 'Stadt' });
    const second = await run('set.shot_add', { from: 50, to: 99, path: 'Karte NRW', cameraName: 'Oben' });
    expect(shotAt(state(), 49)!.path).toBe('C:/sets/Stadt.tessel');
    expect(shotAt(state(), 50)!.id).toBe(second.id);
    const city = sceneAt(state(), 10);
    const map = sceneAt(state(), 60);
    expect(city.order.map((id) => city.objects[id].name)).toEqual(['Rathaus']);
    expect(map.order.map((id) => map.objects[id].name)).toEqual(['NRW']);
    expect(renderSettingsOf(city).environment.preset).toBe('outdoor');
    expect(renderSettingsOf(map).environment.preset).toBe('night');
    // The document's camera keys drive the shot.
    expect(cameraAt(map.animation, 60)!.position).toEqual([0, 50, 1]);
    // Without shots (the editor's own view), the document's own scene.
    expect(sceneAt(state(), 60, { shots: false }).order).toEqual([]);
  });
});

describe('zoom chain', () => {
  const info = (path: string, unitMeters: number, extentMeters: number) => ({ path, unitMeters, anchor: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], extentMeters });

  it('generates one camera key per frame, growing altitude and one shot per scale', () => {
    const steps = [info('Stadt', 1, 1000), info('Karte NRW', 1000, 130_000), info('Erde', 100_000, 6_400_000)];
    const plan = planZoomChain({ steps: steps.map((s) => ({ set: s.path })), from: 10, duration: 4, startAltitude: 5, tilt: 0 }, 30, steps);
    expect(plan.keys.length).toBe(121);
    expect(plan.keys[0].frame).toBe(10);
    expect(plan.keys.at(-1)!.frame).toBe(130);
    expect(plan.shots.map((s) => s.path)).toEqual(['Stadt', 'Karte NRW', 'Erde']);
    expect(plan.shots[0].from).toBe(10);
    expect(plan.shots.at(-1)!.to).toBe(130);
    for (let i = 1; i < plan.shots.length; i++) expect(plan.shots[i].from).toBe(plan.shots[i - 1].to + 1);
    // Straight down: height = altitude / unitMeters, in each set's own units.
    expect(plan.keys[0].position[1]).toBeCloseTo(5);
    const last = plan.keys.at(-1)!;
    expect(last.position[1] * 100_000).toBeCloseTo(6_400_000 * 2.5, -3);
    // Altitude in metres never drops; the frame before a cut holds its key.
    const unit = (frame: number) => steps.find((s) => s.path === plan.shots.find((x) => x.from <= frame && frame <= x.to)!.path)!.unitMeters;
    const altitudes = plan.keys.map((k) => k.position[1] * unit(k.frame));
    for (let i = 1; i < altitudes.length; i++) expect(altitudes[i]).toBeGreaterThanOrEqual(altitudes[i - 1] * 0.999);
    for (const cut of plan.switches) expect(plan.keys.find((k) => k.frame === cut.frame - 1)!.interpolation).toBe('step');
    expect(plan.switches.map((s) => s.altitude)).toEqual([1200, 156000]);
  });

  it('tilts the camera south of the anchor and refuses shrinking altitudes', () => {
    const steps = [info('A', 1, 100)];
    const plan = planZoomChain({ steps: [{ set: 'A' }], from: 0, duration: 1, startAltitude: 10, endAltitude: 100, tilt: 30 }, 10, steps);
    expect(plan.keys[0].position[2]).toBeGreaterThan(0);
    expect(Math.hypot(...plan.keys[0].position)).toBeCloseTo(10);
    expect(() => planZoomChain({ steps: [{ set: 'A', until: 3 }, { set: 'B' }], from: 0, duration: 1, startAltitude: 10, tilt: 0 }, 10, [info('A', 1, 100), info('B', 1, 1000)])).toThrow(/not above where it starts/);
  });

  it('writes camera keys and set shots into the document, ending on the built-in earth', async () => {
    await makeSet('C:/sets/Garten.tessel', async () => {
      await run('scene.add_primitive', { type: 'cube', name: 'Eiche', position: [3, 0, 0] });
    });
    const result = await run('zoom.chain', { steps: [{ set: 'Garten', anchor: 'Eiche' }, { set: 'Erde', anchor: 'Deutschland' }], from: 0, duration: 2 });
    expect(result.shots.map((s: { path: string }) => s.path)).toEqual(['C:/sets/Garten.tessel', 'builtin:erde']);
    expect(state().setShots!.length).toBe(2);
    expect(state().zoomChain!.shotIds.length).toBe(2);
    expect(state().animation!.camera.length).toBe(result.frames);
    // The first key looks at the oak from above.
    expect(state().animation!.camera[0].target).toEqual([3, 1, 0]);
    // Generating again replaces the chain's shots instead of adding more.
    await run('zoom.chain', { steps: [{ set: 'Garten' }, { set: 'Erde' }], from: 0, duration: 2 });
    expect(state().setShots!.length).toBe(2);
    // The earth set is a globe 6371 km across... in 100 km units.
    const earth = setLibrary.get('builtin:erde')!.state;
    expect(setExtentMeters(earth)).toBeGreaterThan(6_300_000);
    expect(resolveAnchor(earth, 'deutschland')!.up[1]).toBeGreaterThan(0.7);
    expect(resolveAnchor(earth, 'Atlantis')).toBeNull();
  });
});

describe('map sets', () => {
  const geojson = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: 'Sauerland' }, geometry: { type: 'Polygon', coordinates: [[[8, 51], [8.5, 51], [8.5, 51.4], [8, 51.4], [8, 51]]] } },
      { type: 'Feature', properties: { name: 'Eifel' }, geometry: { type: 'Polygon', coordinates: [[[6.4, 50.2], [7, 50.2], [7, 50.6], [6.4, 50.6], [6.4, 50.2]]] } },
      { type: 'Feature', properties: { name: 'Rhein' }, geometry: { type: 'LineString', coordinates: [[6.8, 50.4], [7.2, 51.5]] } },
    ],
  };

  it('imports GeoJSON as addressable regions and restyles them', async () => {
    await run('set.new', { name: 'Karte NRW', preset: 'map' });
    const result = await run('map.import_geojson', { geojson });
    expect(result.regions).toEqual(['Sauerland', 'Eifel']);
    expect(result.rivers).toEqual(['Rhein']);
    const map = state().set!.map!;
    expect(state().set!.unitMeters).toBe(1000);
    const sauerland = map.regions.Sauerland;
    const slab = state().objects[sauerland.objectId];
    expect(slab.meta).toMatchObject({ mapRegion: 'Sauerland' });
    // The Sauerland is about 35 km wide and 44 km high.
    const xs = slab.mesh.positions.filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(34.8, 0);
    expect(state().objects[sauerland.labelId!]).toBeDefined();

    await run('map.region_set', { region: 'sauerland', color: '#ff0000', raise: 3 });
    expect(state().objects[sauerland.objectId].transform.position[1]).toBe(3);
    expect(state().objects[sauerland.borderId!].transform.position[1]).toBe(3);
    expect(state().materials[state().objects[sauerland.objectId].materialId!].baseColor).toBe('#ff0000');

    const thick = (id: string) => Math.max(...state().objects[id].mesh.positions.filter((_, i) => i % 3 === 1));
    const before = thick(sauerland.objectId);
    await run('map.style', { style: 'paper' });
    expect(thick(sauerland.objectId)).toBeLessThan(before);
    expect(state().set!.map!.style).toBe('paper');
    // The raise survives a style change.
    expect(state().objects[sauerland.objectId].transform.position[1]).toBe(3);
  });

  it('finds and tags the objects in a region, so parameters can clear it', async () => {
    await run('set.new', { name: 'Karte', preset: 'map' });
    await run('map.import_geojson', { geojson, labels: false });
    const centre = state().set!.map!.regions.Sauerland;
    const [cx, cz] = [centre.rings[0].reduce((s, p) => s + p[0], 0) / centre.rings[0].length, centre.rings[0].reduce((s, p) => s + p[1], 0) / centre.rings[0].length];
    await run('scene.add_primitive', { type: 'cone', name: 'Baum 1', position: [cx, 0, cz] });
    await run('scene.add_primitive', { type: 'cone', name: 'Baum 2', position: [cx + 1, 0, cz] });
    await run('scene.add_primitive', { type: 'cone', name: 'Baum fern', position: [1000, 0, 1000] });
    const found = await run('map.region_objects', { region: 'Sauerland', tag: 'region' });
    expect(found.count).toBe(2);
    await run('set.set_meta', { ids: ['Baum*'], meta: { hideIf: 'gerodeteRegionen has $region' } });
    await run('set.define_param', { name: 'gerodeteRegionen', type: 'list' });
    const cleared = applySetParams(state(), { gerodeteRegionen: ['Sauerland'] });
    const visible = cleared.order.map((id) => cleared.objects[id]).filter((o) => o.name.startsWith('Baum') && o.visible).map((o) => o.name);
    expect(visible).toEqual(['Baum fern']);
  });

  it('adds markers, lines and mountains on top of the regions', async () => {
    await run('set.new', { name: 'Karte', preset: 'map' });
    await run('map.import_geojson', { geojson, labels: false });
    const pin = await run('map.add_marker', { kind: 'house', lonLat: [8.25, 51.2], label: 'Paragrafingen' });
    expect(pin.position[1]).toBeGreaterThan(0);
    const route = await run('map.add_line', { kind: 'sight', lonLats: [[8.1, 51.1], [6.6, 50.3]] });
    expect(state().objects[route.id].mesh.faces.length).toBeGreaterThan(3);
    const mountain = await run('map.add_mountain', { lonLat: [8.3, 51.2], height: 2 });
    expect(state().objects[mountain.id].transform.position[1]).toBeGreaterThan(0);
    expect(createPrimitive('cube').faces.length).toBe(6);
  });
});
