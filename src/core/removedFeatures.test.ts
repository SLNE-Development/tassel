import { describe, expect, it } from 'vitest';
import { encodeMesh } from './fileFormat';
import { MISSING_TEXTURE_PNG } from './minecraft/javaImport';
import { testApp } from './minecraft/testing';
import { evaluateObject } from './modifiers/evaluate';
import { parseProject, serializeProject } from './project';
import { activeDoc } from './state';
import type { PolyMesh } from './types';

const message = (kind: string) => `This file is ${kind} document. Tessel no longer supports this document type; the file was not changed. Tessel 0.3.0 can still open it.`;

/** Files as Tessel 0.3.0 wrote them (content cut down), and the name each one is refused with. */
const removed: [string, string, Record<string, unknown>][] = [
  ['episode', 'an Episode', { episode: { width: 1080, height: 1920, fps: 30, timing: { sentences: [], words: [] }, shots: [], status: 'draft' } }],
  ['series', 'a Series Format', { series: { name: 'Serie', styles: {}, intro: null, effects: [] } }],
  ['storyboard', 'a Storyboard', { storyboard: { episode: { shots: [] }, frames: [], status: 'draft' } }],
  ['set', 'a Set', { set: { unitMeters: 1, params: [], cameras: [], anchors: [], clips: [], rules: [] } }],
  ['minecraft_item', 'a Minecraft Item Definition', { item: { namespace: 'minecraft', id: 'apple', version: '26.3', definition: { model: { type: 'minecraft:model', model: 'minecraft:item/apple' } } } }],
];

const file = (documentFormat: unknown, rest: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 'tessel', version: 1, name: 'Folge', documentFormat, objects: [], groups: [], materials: [], textures: [], ...rest });

describe.each(removed)('a file of the removed document type "%s"', (format, name, content) => {
  it('is refused by name', () => {
    expect(() => parseProject(file(format, content))).toThrow(message(name));
  });

  it('is refused by name even when the rest is missing or broken', () => {
    expect(() => parseProject(JSON.stringify({ documentFormat: format }))).toThrow(message(name));
    expect(() => parseProject(file(format, { objects: 'nope', [format]: 42 }))).toThrow(message(name));
    // Broken compact data would fail in expandCompact; the document type is checked before that.
    expect(() => parseProject(file(format, { objects: [{ mesh: { positions: '!', faces: '!' } }] }))).toThrow(message(name));
  });

  it('is refused by document.load without opening a tab', async () => {
    const t = testApp();
    const before = { docs: Object.keys(t.app().docs), active: t.app().activeDocId };
    await expect(t.run('document.load', { json: file(format, content) })).rejects.toThrow(message(name));
    expect({ docs: Object.keys(t.app().docs), active: t.app().activeDocId }).toEqual(before);
  });

  it('is refused by import.file without changing the document', async () => {
    const t = testApp();
    const before = t.state();
    await expect(t.run('import.file', { format: 'tessel', name: 'x.tessel', text: file(format, content) })).rejects.toThrow(message(name));
    expect(t.state()).toBe(before);
  });

  it('is refused as an asset file', async () => {
    const t = testApp({ assetFiles: { read: async () => file(format, content) } });
    await expect(t.run('asset.define', { path: 'C:/x.tessel' })).rejects.toThrow(message(name));
    expect(t.state().assets).toBeUndefined();
  });
});

describe('files that are not of a removed type', () => {
  it('keeps the schema error for a document type that never existed', () => {
    for (const format of ['banana', 'toString', '__proto__', 'constructor', 5, null]) {
      expect(() => parseProject(file(format))).toThrow(/^Not a valid Tessel file: /);
    }
    for (const json of ['null', '[]', '"episode"', '5']) expect(() => parseProject(json)).toThrow(/^Not a valid Tessel file: /);
  });

  it('loads free and Minecraft Java documents', async () => {
    for (const format of ['free', 'minecraft_java'] as const) {
      const t = testApp();
      await t.run('document.new', { name: 'Kiste', format });
      const saved = serializeProject(activeDoc(t.app()));
      expect(parseProject(saved).state.format ?? 'free').toBe(format);
      const loaded = await t.run('document.load', { json: saved });
      expect(t.app().docs[loaded.id].state.format ?? 'free').toBe(format);
    }
  });
});

describe('a free document with a camera shot list', () => {
  const camera = [
    { frame: 0, position: [0, 1, 5], target: [0, 0, 0], fov: 40, interpolation: 'step' },
    { frame: 24, position: [3, 1, 5], target: [0, 0, 0], fov: 40, interpolation: 'smooth' },
  ];
  const shot = (name: string, from: number, to: number) => ({ name, from, to, position: [0, 1, 5], target: [0, 0, 0], fov: 40, move: 'static', ease: 'smooth' });
  const withShots = (shots: unknown) => file('free', { animation: { version: 2, fps: 24, frameCount: 48, tracks: {}, camera, shots } });
  const dropped = (count: string) => `The camera shot list (${count}) was dropped: Tessel no longer supports shot lists.`;
  const three = withShots([shot('a', 0, 12), shot('b', 12, 24), shot('c', 24, 48)]);
  const cube = () => file('free', { objects: [{ id: 'a', name: 'A', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] } }], animation: { camera, shots: [shot('a', 0, 24)] } });

  it('opens with a warning and keeps the camera keys', () => {
    const parsed = parseProject(three);
    expect(parsed.warnings).toEqual([dropped('3 shots')]);
    expect(parsed.state.animation!.camera).toEqual(camera);
    expect(parsed.state.animation).not.toHaveProperty('shots');
    expect(parseProject(withShots([shot('a', 0, 24)])).warnings).toEqual([dropped('1 shot')]);
  });

  it('loses the shot list when it is saved again', async () => {
    const t = testApp();
    const loaded = await t.run('document.load', { json: three });
    expect(loaded.warnings).toEqual([dropped('3 shots')]);
    const saved = serializeProject(t.app().docs[loaded.id]);
    expect(JSON.parse(saved).animation).not.toHaveProperty('shots');
    expect(JSON.parse(saved).animation.camera).toEqual(camera);
    expect(parseProject(saved).warnings).toEqual([]);
  });

  it('warns when it is imported into another document', async () => {
    const t = testApp();
    const result = await t.run('import.file', { format: 'tessel', name: 'x.tessel', text: cube() });
    expect(result.warnings).toEqual([dropped('1 shot'), 'The camera animation of the project was not imported']);
  });

  it('says nothing about a clean file', async () => {
    const clean = file('free', { animation: { camera } });
    expect(parseProject(clean).warnings).toEqual([]);
    expect(await testApp().run('document.load', { json: clean })).not.toHaveProperty('warnings');
  });

  it('opens whatever stands where the shot list was', () => {
    for (const shots of [null, {}, 'x', 5, []]) {
      const parsed = parseProject(withShots(shots));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.state.animation!.camera).toEqual(camera);
    }
    expect(parseProject(withShots([null, 'x', { from: 'y' }])).warnings).toEqual([dropped('3 shots')]);
  });
});

describe('a free document with figures or particle objects', () => {
  const transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const triangle = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] };
  const object = (id: string, name: string, rest: Record<string, unknown> = {}) => ({ id, name, visible: true, transform, mesh: triangle, modifiers: [], smooth: false, groupId: null, materialId: null, ...rest });
  // What Tessel 0.3.0 wrote: a particle object has an empty mesh of its own, in the plain or the compact form.
  const system = { kind: 'laub', emitter: { shape: 'box', size: [6, 0.5, 6] }, rate: 5, rateKeys: [], lifetime: 6, size: 0.14, speed: 0.6, wind: [0.4, 0, 0], seed: 1, maxParticles: 2000, startFrame: 0 };
  const leaves = (id: string, name: string, rest: Record<string, unknown> = {}) => object(id, name, { mesh: { positions: [], faces: [] }, materialId: 'particles-laub', particles: system, ...rest });
  const compactMesh = { $m: 1, p: '', f: '', i: 16, n: 3 };
  const part = object('head', 'Detlef head', { groupId: 'g', materialId: 'm' });
  const rig = { id: 'f', name: 'Detlef', groupId: 'g', origin: [0, 0, 0], heading: 0, scale: 1, parts: { head: { objectId: 'head', joint: 'neck', center: [0, 1.64, 0], rotation: [0, 0, 0], scale: [1, 1, 1], slot: 'skin' } }, pose: {}, expression: 'neutral', outfit: 'alltag', props: {} };
  const leafMaterial = { id: 'particles-laub', name: 'Partikel laub', baseColor: '#c8742a', metallic: 0, roughness: 0.85, emissive: '#000000', emissiveStrength: 0, normalScale: 1, maps: {} };
  const material = { id: 'm', name: 'Detlef skin', baseColor: '#ddaa88', metallic: 0, roughness: 0.8, emissive: '#000000', emissiveStrength: 0, normalScale: 1, maps: {} };
  const keys = [{ frame: 0, value: [0, 0, 0], interpolation: 'smooth' }, { frame: 24, value: [1, 0, 0], interpolation: 'smooth' }];
  const figureRest = { objects: [part], groups: [{ id: 'g', name: 'Detlef', parentId: null }], materials: [material], animation: { fps: 24, frameCount: 48, tracks: { head: { position: keys } } }, figures: [rig] };
  const figureWarning = (count: string) => `The figure rigs (${count}) were dropped: Tessel no longer supports figures. Their body parts are kept as ordinary objects with their materials, group and animation keys.`;
  const particleWarning = (start: string, names: string) => `${start} removed (${names}): Tessel no longer supports particle systems.`;

  it('keeps the body parts of a figure with material, group and keys', () => {
    const parsed = parseProject(file('free', figureRest));
    expect(parsed.warnings).toEqual([figureWarning('1 figure')]);
    expect(parsed.state).not.toHaveProperty('figures');
    expect(parsed.state.objects.head).toMatchObject({ name: 'Detlef head', groupId: 'g', materialId: 'm' });
    expect(parsed.state.objects.head.mesh).toEqual(triangle);
    expect(parsed.state.animation!.tracks.head.position).toEqual(keys);
    expect(parseProject(file('free', { figures: [rig, { ...rig, id: 'f2' }] })).warnings).toEqual([figureWarning('2 figures')]);
  });

  it.each([
    ['plain', { positions: [], faces: [] }],
    ['compact', compactMesh],
  ])('removes particle objects (%s form) and names them', (_form, mesh) => {
    const parsed = parseProject(file('free', { objects: [object('a', 'Kiste'), leaves('p', 'Laub', { mesh }), leaves('q', 'Regen', { mesh })], animation: { tracks: { p: { position: keys }, a: { position: keys } } } }));
    expect(parsed.warnings).toEqual([particleWarning('2 particle objects were', '"Laub", "Regen"')]);
    expect(parsed.state.order).toEqual(['a']);
    expect(Object.keys(parsed.state.objects)).toEqual(['a']);
    expect(Object.keys(parsed.state.animation!.tracks)).toEqual(['a']);
  });

  it('keeps a particle object that has geometry of its own as an ordinary object', () => {
    const compact = encodeMesh(triangle as PolyMesh);
    for (const mesh of [triangle, compact]) {
      const parsed = parseProject(file('free', { objects: [leaves('a', 'Kiste', { mesh }), leaves('p', 'Laub')] }));
      expect(parsed.warnings).toEqual([
        particleWarning('1 particle object was', '"Laub"'),
        '1 particle object was kept as an ordinary object because it has geometry of its own ("Kiste"): Tessel no longer supports particle systems.',
      ]);
      expect(parsed.state.order).toEqual(['a']);
      expect(parsed.state.objects.a.mesh).toEqual(triangle);
      expect(parsed.state.objects.a).not.toHaveProperty('particles');
    }
  });

  it('names at most five removed objects', () => {
    const many = Array.from({ length: 7 }, (_, i) => leaves(`p${i}`, `Laub ${i}`));
    expect(parseProject(file('free', { objects: many })).warnings).toEqual([particleWarning('7 particle objects were', '"Laub 0", "Laub 1", "Laub 2", "Laub 3", "Laub 4" and 2 more')]);
    expect(parseProject(file('free', { objects: [leaves('p', 'Laub')] })).warnings).toEqual([particleWarning('1 particle object was', '"Laub"')]);
  });

  it('opens a file with both and saves it without them', async () => {
    const t = testApp();
    const json = file('free', { ...figureRest, objects: [part, leaves('p', 'Laub')], materials: [material, leafMaterial] });
    const loaded = await t.run('document.load', { json });
    expect(loaded.warnings).toEqual([figureWarning('1 figure'), particleWarning('1 particle object was', '"Laub"')]);
    for (const compact of [false, true]) {
      const saved = serializeProject(t.app().docs[loaded.id], { compact });
      expect(JSON.parse(saved)).not.toHaveProperty('figures');
      const again = parseProject(saved);
      expect(again.warnings).toEqual([]);
      expect(again.state.order).toEqual(['head']);
      // The material made for the leaves is an ordinary material of the document and stays.
      expect(again.state.materials['particles-laub'].name).toBe('Partikel laub');
    }
  });

  it('leaves a boolean modifier that targets a removed object harmless', () => {
    const cube = object('a', 'Kiste', { modifiers: [{ id: 'b', type: 'boolean', enabled: true, operation: 'difference', targetId: 'p' }] });
    const { state } = parseProject(file('free', { objects: [cube, leaves('p', 'Laub')] }));
    const evaluated = evaluateObject(state, 'a');
    expect(evaluated.mesh).toEqual(triangle);
    expect(evaluated.errors.b).toBe('The target object "p" does not exist');
  });

  it('opens whatever stands where the removed data was', () => {
    for (const figures of [null, {}, 'x', 5, []]) expect(parseProject(file('free', { figures })).warnings).toEqual([]);
    expect(parseProject(file('free', { figures: [{ id: 'f' }, null] })).warnings).toEqual([figureWarning('2 figures')]);
    // A value that cannot be a particle system leaves the object and its geometry alone.
    for (const particles of [null, 5, 'x', false, []]) {
      const parsed = parseProject(file('free', { objects: [object('a', 'Kiste', { particles })] }));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.state.objects.a.mesh).toEqual(triangle);
      expect(parsed.state.objects.a).not.toHaveProperty('particles');
    }
    // A broken system or a broken rest of the object goes with the removed object.
    const broken = [{ particles: {} }, { name: 5, particles: { kind: 'x' }, mesh: 'no', transform: 'no' }];
    const parsed = parseProject(file('free', { objects: broken }));
    expect(parsed.warnings).toEqual([particleWarning('2 particle objects were', '(unnamed), (unnamed)')]);
    expect(parsed.state.order).toEqual([]);
    expect(() => parseProject(file('free', { objects: [null] }))).toThrow(/^Not a valid Tessel file: /);
    expect(() => parseProject(file('free', { objects: 'x' }))).toThrow(/^Not a valid Tessel file: /);
  });
});

describe('a free document with set inclusions, set shots or a zoom chain', () => {
  const transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const triangle = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] };
  const object = (id: string, name: string, rest: Record<string, unknown> = {}) => ({ id, name, visible: true, transform, mesh: triangle, modifiers: [], smooth: false, groupId: null, materialId: null, ...rest });
  const setRef = { path: 'C:/sets/Stadt.tessel', params: {} };
  const inclusion = (id: string, name: string, rest: Record<string, unknown> = {}) => object(id, name, { mesh: { positions: [], faces: [] }, setRef, ...rest });
  const shot = { id: 's', from: 0, to: 24, path: 'C:/sets/Stadt.tessel', params: {}, transition: 'cut' };
  const zoomChain = { steps: [{ set: 'Stadt' }], from: 0, duration: 2, startAltitude: 5, tilt: 0, shotIds: ['s'] };
  const camera = [{ frame: 0, position: [0, 1, 5], target: [0, 0, 0], fov: 40, interpolation: 'smooth' }];
  const inclusionWarning = (start: string, names: string) => `${start} removed (${names}): Tessel no longer supports sets.`;
  const shotWarning = (count: string) => `The set shots (${count}) were dropped: Tessel no longer supports sets.`;
  const zoomWarning = 'The zoom chain was dropped: Tessel no longer supports zoom chains.';
  const full = () => file('free', { objects: [object('a', 'Kiste'), inclusion('p', 'Stadt')], setShots: [shot, { ...shot, id: 't' }], zoomChain, animation: { camera } });

  it('removes inclusions, names what was dropped and keeps the camera keys', () => {
    const parsed = parseProject(full());
    expect(parsed.warnings).toEqual([shotWarning('2 shots'), zoomWarning, inclusionWarning('1 set inclusion was', '"Stadt"')]);
    expect(parsed.state.order).toEqual(['a']);
    expect(parsed.state.animation!.camera).toEqual(camera);
    expect(parsed.state).not.toHaveProperty('setShots');
    expect(parsed.state).not.toHaveProperty('zoomChain');
    expect(parseProject(file('free', { setShots: [shot] })).warnings).toEqual([shotWarning('1 shot')]);
  });

  it('keeps an inclusion that has geometry of its own as an ordinary object', () => {
    const parsed = parseProject(file('free', { objects: [inclusion('a', 'Kiste', { mesh: triangle })] }));
    expect(parsed.warnings).toEqual(['1 set inclusion was kept as an ordinary object because it has geometry of its own ("Kiste"): Tessel no longer supports sets.']);
    expect(parsed.state.objects.a.mesh).toEqual(triangle);
    expect(parsed.state.objects.a).not.toHaveProperty('setRef');
  });

  it('saves the document without the removed data', async () => {
    const t = testApp();
    const loaded = await t.run('document.load', { json: full() });
    expect(loaded.warnings).toHaveLength(3);
    for (const compact of [false, true]) {
      const saved = serializeProject(t.app().docs[loaded.id], { compact });
      for (const key of ['setShots', 'zoomChain', 'setRef']) expect(saved).not.toContain(`"${key}"`);
      expect(parseProject(saved).warnings).toEqual([]);
    }
  });

  it('warns when it is imported into another document', async () => {
    const t = testApp();
    const result = await t.run('import.file', { format: 'tessel', name: 'x.tessel', text: full() });
    expect(result.warnings).toEqual(expect.arrayContaining([shotWarning('2 shots'), zoomWarning, inclusionWarning('1 set inclusion was', '"Stadt"')]));
  });

  it('opens whatever stands where the removed data was', () => {
    for (const value of [null, {}, 'x', 5, []]) {
      const parsed = parseProject(file('free', { setShots: value, objects: [object('a', 'Kiste', { setRef: null })] }));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.state.order).toEqual(['a']);
    }
    for (const value of [null, 'x', 5, []]) {
      expect(parseProject(file('free', { zoomChain: value })).warnings).toEqual([]);
      const parsed = parseProject(file('free', { objects: [object('a', 'Kiste', { setRef: value })] }));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.state.objects.a).not.toHaveProperty('setRef');
    }
    expect(parseProject(file('free', { zoomChain: {}, setShots: [null] })).warnings).toEqual([shotWarning('1 shot'), zoomWarning]);
  });
});

describe('a free document with data of the world tools', () => {
  const transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const triangle = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1, 2]] };
  // What Tessel 0.3.0 wrote: the source data, and the meshes generated from it in their own groups.
  const meta = { edge: 'a-b', part: 'carriageway', kind: 'road', generated: true, source: 'world' };
  const road = { id: 'r', name: 'Straße a-b', visible: true, transform, mesh: triangle, modifiers: [], smooth: false, groupId: 'world-roads', materialId: null, meta };
  const groups = [{ id: 'world', name: 'Welt (generiert)', parentId: null }, { id: 'world-roads', name: 'Straßen', parentId: 'world' }];
  const roads = { nodes: [{ id: 'a', x: 0, z: 0, kind: 'open' }, { id: 'b', x: 20, z: 0, kind: 'open' }], edges: [{ id: 'a-b', from: 'a', to: 'b', profile: 'sammel' }] };
  const world = {
    roads,
    terrain: { size: 20, resolution: 1, center: [0, 0], heights: [0, 0, 0, 0], layers: [0] },
    water: [{ id: 'see', kind: 'lake', polygon: [[50, 0], [60, 0], [60, 10]], depth: 1, bank: 'kai' }],
    buildingBlocks: [{ id: 'block', polygon: [[0, 20], [20, 20], [20, 34]], floors: 2, floorHeight: 3, roof: 'flat', facadeStyle: 'modern', depth: 12, courtyard: false }],
  };
  const full = () => file('free', { objects: [road], groups, world });
  const warning = 'The source data of the world tools (roads, terrain, water, building blocks) was dropped: Tessel no longer supports them. The objects they generated are kept as ordinary objects.';

  it('keeps the generated objects with their metadata and groups', () => {
    const parsed = parseProject(full());
    expect(parsed.warnings).toEqual([warning]);
    expect(parsed.state).not.toHaveProperty('world');
    expect(parsed.state.objects.r).toMatchObject({ name: 'Straße a-b', groupId: 'world-roads', meta });
    expect(parsed.state.objects.r.mesh).toEqual(triangle);
    expect(parsed.state.groups['world-roads']).toMatchObject({ name: 'Straßen', parentId: 'world' });
  });

  it('saves the document without the source data', async () => {
    const t = testApp();
    const loaded = await t.run('document.load', { json: full() });
    expect(loaded.warnings).toEqual([warning]);
    for (const compact of [false, true]) {
      const saved = serializeProject(t.app().docs[loaded.id], { compact });
      expect(JSON.parse(saved)).not.toHaveProperty('world');
      const again = parseProject(saved);
      expect(again.warnings).toEqual([]);
      expect(again.state.objects.r.meta).toEqual(meta);
    }
  });

  it('warns when it is imported into another document', async () => {
    const t = testApp();
    const result = await t.run('import.file', { format: 'tessel', name: 'x.tessel', text: full() });
    expect(result.warnings).toEqual([warning]);
    const imported = Object.values(t.state().objects).find((o) => o.name === road.name);
    expect(imported?.mesh).toEqual(triangle);
  });

  it('warns for each part on its own', () => {
    for (const [key, value] of Object.entries(world)) expect(parseProject(file('free', { world: { [key]: value } })).warnings).toEqual([warning]);
  });

  it('opens silently when the field holds nothing, whatever stands there', () => {
    const empty = { roads: { nodes: [], edges: [] }, water: [], buildingBlocks: [] };
    for (const value of [null, {}, 'x', 5, [], empty, { roads: 'x', terrain: {}, water: {}, buildingBlocks: 5 }, { roads: null, terrain: null }]) {
      const parsed = parseProject(file('free', { world: value }));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.state).not.toHaveProperty('world');
    }
  });

  it('opens a file with broken source data', () => {
    expect(parseProject(file('free', { world: { roads: { nodes: [null] }, terrain: { size: 'x' }, water: [5] } })).warnings).toEqual([warning]);
  });
});

describe('a Minecraft factory model', () => {
  const warning = 'This file is a Minecraft factory model. It was opened as a plain Minecraft Java model; the machine data (ports, footprint, facings) was dropped: Tessel no longer supports factory models.';
  // What Tessel 0.3.0 wrote, cut down: a Java model with `documentFormat` minecraft_factory and the machine in `factory`.
  const java = { version: '26.3', fileName: 'gear', parent: 'block/block', ambientOcclusion: false, guiLight: 'front', textureSize: [32, 32], credit: 'me', particle: null, display: { gui: { rotation: [30, 45, 0], translation: [0, 0, 0], scale: [0.5, 0.5, 0.5] } } };
  const factory = {
    id: 'factory:gear',
    displayName: 'Gear',
    footprint: [1, 1, 1],
    anchor: [0, 0, 0],
    facings: ['north', 'east'],
    defaultFacing: 'north',
    properties: { speed: 1 },
    ports: [{ uid: 'u', id: 'in', name: 'In', kind: 'input', resource: 'item', connector: 'conveyor', face: 'south', position: [8, 4, 16], size: [14, 2], capacity: null, rate: null, tags: [], properties: {} }],
  };
  const face = { enabled: true, texture: 't', uv: [0, 0, 16, 4], rotation: 90, tintIndex: null, cullface: null };
  const cuboid = { from: [-8, -2, -8], to: [8, 2, 8], inflate: 0, rescale: false, shade: true, lightEmission: 3, shadeDirectionOverride: null, locked: false, export: true, color: 2, faces: Object.fromEntries(['north', 'east', 'south', 'west', 'up', 'down'].map((f) => [f, face])) };
  const element = { id: 'a', name: 'belt', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { positions: [], faces: [] }, modifiers: [], smooth: false, groupId: 'g', materialId: null, cuboid };
  const content = {
    java,
    factory,
    objects: [element],
    groups: [{ id: 'g', name: 'base', parentId: null, pivot: [8, 0, 8] }],
    textures: [{ id: 't', name: 'belt', mimeType: 'image/png', data: MISSING_TEXTURE_PNG, width: 16, height: 16, java: { namespace: 'mymod', folder: 'block', key: '0' } }],
  };
  const full = () => file('minecraft_factory', content);

  it('opens as a plain Java model with everything but the machine data', () => {
    const parsed = parseProject(full());
    expect(parsed.warnings).toEqual([warning]);
    expect(parsed.state.format).toBe('minecraft_java');
    expect(parsed.state).not.toHaveProperty('factory');
    expect(parsed.state).toEqual(parseProject(file('minecraft_java', { ...content, factory: undefined })).state);
    expect(parsed.state.java).toMatchObject({ fileName: 'gear', parent: 'block/block', display: java.display });
    expect(parsed.state.objects.a.cuboid).toEqual(cuboid);
    expect(parsed.state.objects.a.groupId).toBe('g');
    expect(parsed.state.groups.g.pivot).toEqual([8, 0, 8]);
    expect(parsed.state.textures.t.java).toEqual({ namespace: 'mymod', folder: 'block', key: '0' });
  });

  it('is saved as a Java model', async () => {
    const t = testApp();
    const loaded = await t.run('document.load', { json: full() });
    expect(loaded.warnings).toEqual([warning]);
    for (const compact of [false, true]) {
      const saved = serializeProject(t.app().docs[loaded.id], { compact });
      expect(JSON.parse(saved).documentFormat).toBe('minecraft_java');
      expect(JSON.parse(saved)).not.toHaveProperty('factory');
      expect(parseProject(saved).warnings).toEqual([]);
    }
  });

  it('warns when it is imported into another document', async () => {
    const t = testApp();
    const result = await t.run('import.file', { format: 'tessel', name: 'x.tessel', text: full() });
    expect(result.warnings).toContain(warning);
  });

  it('opens whatever stands where the machine data was', () => {
    for (const value of [undefined, null, {}, 'x', 5, [], { ports: 'no' }]) {
      const parsed = parseProject(file('minecraft_factory', { factory: value }));
      expect(parsed.warnings).toEqual([warning]);
      expect(parsed.state.format).toBe('minecraft_java');
    }
    // In a document of another format the field is an unknown key like any other.
    for (const format of ['free', 'minecraft_java']) {
      const parsed = parseProject(file(format, { factory }));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.state).not.toHaveProperty('factory');
    }
  });
});
