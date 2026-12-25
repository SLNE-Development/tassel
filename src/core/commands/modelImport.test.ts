import { describe, expect, it } from 'vitest';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { testApp } from '../minecraft/testing';
import { factorySidecarByName, joinPath, looksLikeFactorySidecar, looksLikeItemDefinition, normalisePath, relativePath, splitPath, type ModelFileService } from '../modelFiles';
import { parseProject } from '../project';
import { looksLikeJavaModel } from './modelImport';

const png = `data:image/png;base64,${MISSING_TEXTURE_PNG}`;

const javaBlock = JSON.stringify({
  meta: { format_version: '4.10', model_format: 'java_block', box_uv: false },
  name: 'lamp',
  resolution: { width: 16, height: 16 },
  elements: [
    { name: 'base', type: 'cube', uuid: 'a', from: [0, 0, 0], to: [16, 4, 16], origin: [8, 8, 8], rotation: [0, 0, 0], faces: { up: { uv: [0, 0, 16, 16], texture: 0 } } },
    { name: 'hand', type: 'locator', uuid: 'b', position: [0, 0, 0] },
  ],
  outliner: ['a', 'b'],
  textures: [{ name: 'lamp.png', id: '0', namespace: 'mymod', folder: 'block', source: png, width: 16, height: 16 }],
  animations: [{ name: 'glow', uuid: 'c' }],
});

const entity = JSON.stringify({
  meta: { format_version: '4.10', model_format: 'modded_entity', box_uv: true },
  name: 'critter',
  resolution: { width: 64, height: 32 },
  elements: [{ name: 'body', type: 'cube', uuid: 'a', from: [-4, 0, -4], to: [4, 8, 4], origin: [0, 0, 0], uv_offset: [0, 0], faces: Object.fromEntries(['north', 'east', 'south', 'west', 'up', 'down'].map((f) => [f, { texture: 0 }])) }],
  outliner: ['a'],
  textures: [{ name: 'critter.png', source: png, width: 64, height: 32 }],
});

/** An in-memory folder of model files. */
function folderService(files: Record<string, string>) {
  const written: Record<string, string> = {};
  const service: ModelFileService = {
    source: () => ({ model: async () => null, texture: async () => null }),
    list: async (folder, recursive) =>
      Object.keys(files).filter((p) => {
        const rel = relativePath(folder, p);
        return rel !== null && (recursive || !rel.includes('/'));
      }),
    readJava: async (path) => ({ json: files[path], images: {} }),
    readBbmodel: async (path) => ({ text: files[path], images: {} }),
    write: async (path, text, overwrite) => {
      if (!overwrite && (written[path] !== undefined || files[path] !== undefined)) throw new Error(`"${path}" already exists`);
      written[path] = text;
    },
  };
  return { service, written };
}

describe('opening Blockbench projects', () => {
  it('opens a java_block project as a Minecraft document and reports what was dropped', async () => {
    const t = testApp();
    const result = await t.run('document.import_bbmodel', { text: javaBlock, name: 'lamp' });
    expect(result.format).toBe('minecraft_java');
    expect(result.elements).toBe(1);
    expect(result.dropped.map((d: { kind: string }) => d.kind).sort()).toEqual(['animation', 'locator']);
    expect(t.state().format).toBe('minecraft_java');
    expect(Object.values(t.state().textures)[0].java).toEqual({ namespace: 'mymod', folder: 'block', key: '0' });
  });

  it('opens other projects as free documents', async () => {
    const t = testApp();
    const result = await t.run('document.import_bbmodel', { text: entity, name: 'critter' });
    expect(result.format).toBe('free');
    expect(t.state().format ?? 'free').toBe('free');
    expect(Object.keys(t.state().materials)).toHaveLength(1);
  });

  it('opens files by path through the model file service', async () => {
    const { service } = folderService({ '/m/lamp.bbmodel': javaBlock });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.open_model_file', { path: '/m/lamp.bbmodel' });
    expect(result.name).toBe('lamp');
    await expect(t.run('document.open_model_file', { path: '/m/x.obj' })).rejects.toThrow(/not a .json or .bbmodel/);
  });
});

describe('converting folders', () => {
  const files = {
    'C:\\pack\\lamp.bbmodel': javaBlock,
    'C:\\pack\\critter.bbmodel': entity,
    'C:\\pack\\models\\block\\stone.json': JSON.stringify({ parent: 'block/cube_all', textures: { all: 'block/stone' } }),
    'C:\\pack\\blockstates\\stone.json': JSON.stringify({ variants: { '': { model: 'block/stone' } } }),
    'C:\\pack\\broken.json': '{ not json',
  };

  it('writes .tessel projects with the folder structure and a summary', async () => {
    const { service, written } = folderService(files);
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: 'C:\\pack', output: 'C:\\out' });
    expect(result.converted.map((c: { output: string }) => c.output).sort()).toEqual(['C:\\out\\critter.tessel', 'C:\\out\\lamp.tessel', 'C:\\out\\models\\block\\stone.tessel']);
    expect(result.skipped.map((s: { source: string }) => s.source).sort()).toEqual(['C:\\pack\\blockstates\\stone.json', 'C:\\pack\\broken.json']);
    expect(result.failed).toEqual([]);
    expect(parseProject(written['C:\\out\\lamp.tessel']).state.format).toBe('minecraft_java');
    expect(result.converted.find((c: { source: string }) => c.source.endsWith('lamp.bbmodel')).warnings.join(' ')).toMatch(/locator/);
    // A second run does not replace what is there.
    const again = await t.run('document.convert_models', { folder: 'C:\\pack', output: 'C:\\out' });
    expect(again.converted).toEqual([]);
    expect(again.skipped.some((s: { reason: string }) => /already exists/.test(s.reason))).toBe(true);
  });

  it('re-exports Java JSON, skipping free projects and never replacing sources', async () => {
    const { service, written } = folderService(files);
    const t = testApp({ modelFiles: service });
    const into = await t.run('document.convert_models', { folder: 'C:\\pack', target: 'json', recursive: false });
    expect(into.skipped.find((s: { source: string }) => s.source.endsWith('critter.bbmodel')).reason).toMatch(/not a Java/);
    expect(JSON.parse(written['C:\\pack\\lamp.json']).textures).toEqual({ 0: 'mymod:block/lamp' });
    const sameFolder = await t.run('document.convert_models', { folder: 'C:\\pack\\models\\block', target: 'json' });
    expect(sameFolder.skipped[0].reason).toMatch(/replace a source file/);
  });
});

describe('two sources with the same output', () => {
  const model = (to: number) => JSON.stringify({ elements: [{ from: [0, 0, 0], to: [to, to, to], faces: {} }] });

  for (const overwrite of [true, false]) {
    it(`converts the first and skips the second, naming the first (overwrite ${overwrite})`, async () => {
      const { service, written } = folderService({ '/p/rock.bbmodel': javaBlock, '/p/rock.json': model(4) });
      const t = testApp({ modelFiles: service });
      const result = await t.run('document.convert_models', { folder: '/p', output: '/out', overwrite });
      expect(result.converted.map((c: { source: string }) => c.source)).toEqual(['/p/rock.bbmodel']);
      expect(result.skipped).toEqual([{ source: '/p/rock.json', reason: collision('/p/rock.bbmodel', '/out/rock.tessel') }]);
      expect(Object.keys(written)).toEqual(['/out/rock.tessel']);
      // The Blockbench project kept its texture: the Java model did not replace it.
      expect(Object.values(parseProject(written['/out/rock.tessel']).state.textures)).toHaveLength(1);
    });
  }

  const collision = (first: string, target: string) =>
    `${first} was already converted to ${target} in this run (names that differ only in case count as the same file); rename one of the two, or move it to another folder`;

  it('treats names that differ only in case as the same output, in file and folder names', async () => {
    const { service, written } = folderService({ 'C:\\p\\A\\Rock.json': model(2), 'C:\\p\\a\\rock.json': model(4) });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: 'C:\\p', output: 'C:\\out', overwrite: true });
    expect(Object.keys(written)).toEqual(['C:\\out\\A\\Rock.tessel']);
    expect(result.skipped).toEqual([{ source: 'C:\\p\\a\\rock.json', reason: collision('C:\\p\\A\\Rock.json', 'C:\\out\\A\\Rock.tessel') }]);
  });

  it('takes the sources in path order, however they are listed', async () => {
    const { service } = folderService({ '/p/rock.json': model(4), '/p/rock.bbmodel': javaBlock });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: '/p', output: '/out' });
    expect(result.converted.map((c: { source: string }) => c.source)).toEqual(['/p/rock.bbmodel']);
  });

  it('converts equal names in different subfolders', async () => {
    const { service, written } = folderService({ '/p/a/rock.json': model(2), '/p/b/rock.json': model(4) });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: '/p', output: '/out' });
    expect(result.skipped).toEqual([]);
    expect(Object.keys(written).sort()).toEqual(['/out/a/rock.tessel', '/out/b/rock.tessel']);
  });

  it('lets the second be converted when the first one was not', async () => {
    const { service, written } = folderService({ '/p/broken.bbmodel': '{ not', '/p/broken.json': model(2), '/p/free.bbmodel': entity, '/p/free.json': model(4) });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: '/p', output: '/out', target: 'json' });
    expect(result.converted.map((c: { source: string }) => c.source)).toEqual(['/p/broken.json', '/p/free.json']);
    expect(Object.keys(written).sort()).toEqual(['/out/broken.json', '/out/free.json']);
  });

  it('writes nothing over a source, also one that is converted later', async () => {
    const { service, written } = folderService({ '/p/rock.bbmodel': javaBlock, '/p/rock.json': model(4) });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: '/p', target: 'json', overwrite: true });
    expect(written).toEqual({});
    expect(result.converted).toEqual([]);
    expect(result.skipped.map((s: { reason: string }) => s.reason)).toEqual(Array(2).fill('the output would replace a source file; choose another output folder'));
  });
});

describe('other spellings of the source folder', () => {
  const model = JSON.stringify({ elements: [] });
  const reason = 'the output would replace a source file; choose another output folder';

  for (const [folder, output] of [
    ['/p', '/p/.'],
    ['/p', '/p/sub/..'],
    ['/p', '/q/../p'],
    ['/p', '//p'],
    ['/a/p', '/a//p/'],
    ['/a/p', '//a/p'],
    ['C:\\p', 'C:/p/./'],
    ['C:\\p', 'c:\\q\\..\\P'],
    ['\\\\host\\share\\p', '//host/share//x/../p'],
  ]) {
    it(`never writes over a source with output ${output}`, async () => {
      const sep = folder.includes('\\') ? '\\' : '/';
      const { service, written } = folderService({ [`${folder}${sep}rock.json`]: model });
      const t = testApp({ modelFiles: service });
      const result = await t.run('document.convert_models', { folder, output, target: 'json', overwrite: true });
      expect(written).toEqual({});
      expect(result.skipped.map((s: { reason: string }) => s.reason)).toEqual([reason]);
    });
  }
});

describe('factory sidecars', () => {
  // The <model>.factory.json Tessel 0.3.0 wrote next to a model, cut down.
  const sidecar = JSON.stringify({ schema_version: 1, generator: 'Tessel', machine: { id: 'factory:gear', model: 'gear' }, footprint: { size: [1, 1, 1] }, rotation: {}, ports: [], facings: {} });
  const model = JSON.stringify({ textures: { all: 'block/stone' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { up: { texture: '#all' } } }] });
  const reason = 'the machine data of a factory model, which Tessel no longer supports';
  const byName = (path: string) => `"${path}" is ${reason}. Open the model "gear.json" instead.`;
  const byContent = `This file is ${reason}. Open the model .json it belongs to instead.`;

  it('does not convert a model onto the machine data of a factory model', async () => {
    const { service, written } = folderService({ '/m/gear.factory.bbmodel': javaBlock });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: '/m', target: 'json', overwrite: true });
    expect(written).toEqual({});
    expect(result).toMatchObject({ converted: [], skipped: [{ source: '/m/gear.factory.bbmodel', reason: 'the output would be a .factory.json file, the machine data of a factory model, which Tessel no longer supports and does not overwrite' }] });
  });

  it('opens the model that has a sidecar next to it as a plain model', async () => {
    const { service } = folderService({ '/m/gear.json': model, '/m/gear.factory.json': sidecar });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.open_model_file', { path: '/m/gear.json' });
    expect(result).toMatchObject({ format: 'minecraft_java', elements: 1 });
    expect(t.state()).not.toHaveProperty('factory');
  });

  it('refuses the sidecar by its name, whatever it holds, and by its content', async () => {
    const { service } = folderService({ '/m/gear.factory.json': '{}', 'C:\\m\\gear.Factory.JSON': sidecar, '/m/other.json': sidecar });
    const t = testApp({ modelFiles: service });
    const before = Object.keys(t.app().docs);
    for (const path of ['/m/gear.factory.json', 'C:\\m\\gear.Factory.JSON']) await expect(t.run('document.open_model_file', { path })).rejects.toThrow(byName(path));
    await expect(t.run('document.open_model_file', { path: '/m/other.json' })).rejects.toThrow(`"/m/other.json" is ${reason}.`);
    await expect(t.run('document.import_java', { json: sidecar, name: 'gear.factory' })).rejects.toThrow(byContent);
    await expect(t.run('document.import_java', { json: `\uFEFF${sidecar}` })).rejects.toThrow(byContent);
    expect(Object.keys(t.app().docs)).toEqual(before);
  });

  it('skips sidecars when converting a folder', async () => {
    const { service, written } = folderService({ 'C:\\p\\gear.json': model, 'C:\\p\\gear.factory.json': '{}', 'C:\\p\\renamed.json': sidecar });
    // The backend refuses to read a sidecar by its name.
    const readJava = service.readJava;
    service.readJava = async (path) => {
      if (path.endsWith('.factory.json')) throw new Error('refused');
      return readJava(path);
    };
    const t = testApp({ modelFiles: service });
    for (const target of ['tessel', 'json']) {
      const result = await t.run('document.convert_models', { folder: 'C:\\p', output: 'C:\\out', target });
      expect(result.failed).toEqual([]);
      expect(result.skipped).toEqual([
        { source: 'C:\\p\\gear.factory.json', reason },
        { source: 'C:\\p\\renamed.json', reason },
      ]);
      expect(result.converted.map((c: { source: string }) => c.source)).toEqual(['C:\\p\\gear.json']);
    }
    expect(Object.keys(written).sort()).toEqual(['C:\\out\\gear.json', 'C:\\out\\gear.tessel']);
  });

  it('never takes a model or other pack JSON for a sidecar', () => {
    expect(looksLikeFactorySidecar(sidecar)).toBe(true);
    const others = [
      model,
      '{}',
      'null',
      '[]',
      'not json',
      '{"schema_version":1}',
      '{"schema_version":"1","machine":{}}',
      '{"schema_version":1,"machine":{},"elements":[]}',
      '{"schema_version":1,"ports":[],"model":{"type":"minecraft:model"}}',
    ];
    for (const json of others) expect(looksLikeFactorySidecar(json), json).toBe(false);
    for (const path of ['/x/gear.json', '/x/factory.json', '/x/gear.factory.json.bak', '/x.factory.json/gear.json']) expect(factorySidecarByName(path), path).toBeNull();
  });
});

describe('helpers', () => {
  it('splits and joins paths of both styles', () => {
    expect(splitPath('C:\\a\\b.bbmodel')).toMatchObject({ dir: 'C:\\a', stem: 'b', ext: 'bbmodel' });
    expect(relativePath('C:\\A', 'c:\\a\\x\\y.json')).toBe('x/y.json');
    expect(relativePath('/a', '/ab/c.json')).toBeNull();
    expect(joinPath('/out/', 'x/y.tessel')).toBe('/out/x/y.tessel');
  });

  it('compares paths without ".", ".." and repeated separators, keeping drive and share', () => {
    const spellings: [string, string][] = [
      ['/a//b/./c/../d/', '/a/b/d'],
      ['/../..', '/'],
      ['C:\\a\\..\\..\\b', 'C:/b'],
      ['C:\\', 'C:/'],
      ['\\\\host\\share\\a\\..\\..', '//host/share'],
      // The verbatim prefixes of Windows name the same drive and share.
      ['\\\\?\\C:\\a\\.\\b', 'C:/a/b'],
      ['\\\\?\\UNC\\host\\share\\a', '//host/share/a'],
      ['\\\\.\\C:\\a', 'C:/a'],
      // Only "//name/name" is a share; a doubled slash before one folder is just a doubled slash.
      ['//p', '/p'],
    ];
    for (const [path, expected] of spellings) expect(normalisePath(path), path).toBe(expected);
  });

  it('tells models from other pack JSON', () => {
    expect(looksLikeJavaModel('{"parent":"item/generated"}')).toBe(true);
    expect(looksLikeJavaModel('{"variants":{}}')).toBe(false);
    expect(looksLikeJavaModel('{"model":{"type":"minecraft:model"}}')).toBe(false);
    expect(looksLikeJavaModel('{"item.x":"X"}')).toBe(false);
  });
});

describe('item definitions', () => {
  const definition = JSON.stringify({ model: { type: 'minecraft:model', model: 'mymod:item/gear' } });
  // Item models as the game ships them: the files a definition points to.
  const generated = JSON.stringify({ parent: 'minecraft:item/generated', textures: { layer0: 'mymod:item/gear' } });
  const handheld = JSON.stringify({ parent: 'item/handheld', textures: { layer0: 'item/stick' }, display: { gui: { rotation: [0, 0, 0], scale: [1, 1, 1] } } });
  const reason = 'a Minecraft item definition, which Tessel does not support';
  const hint = 'Open the model it names (in assets/<namespace>/models) instead.';

  it('are recognised, with or without a BOM, and item models are not taken for one', () => {
    expect(looksLikeItemDefinition(definition)).toBe(true);
    expect(looksLikeItemDefinition(`\uFEFF${definition}`)).toBe(true);
    expect(looksLikeItemDefinition('{"model":{"type":"minecraft:condition"},"hand_animation_on_swap":false}')).toBe(true);
    for (const json of [generated, handheld, '{"elements":[]}', '{}', 'null', '[]', 'not json', '{"model":"item/gear"}', '{"model":{}}', '{"parent":"block/block","model":{"type":"x"}}']) {
      expect(looksLikeItemDefinition(json), json).toBe(false);
    }
  });

  it('are refused by document.open_model_file and document.import_java without opening a tab', async () => {
    const { service } = folderService({ '/m/items/gear.json': definition });
    const t = testApp({ modelFiles: service });
    const before = Object.keys(t.app().docs);
    await expect(t.run('document.open_model_file', { path: '/m/items/gear.json' })).rejects.toThrow(`"/m/items/gear.json" is ${reason}. ${hint}`);
    await expect(t.run('document.import_java', { json: definition, name: 'gear' })).rejects.toThrow(`This file is ${reason}. ${hint}`);
    expect(Object.keys(t.app().docs)).toEqual(before);
  });

  it('are skipped when converting a folder, unlike item models', async () => {
    const { service, written } = folderService({ '/p/items/gear.json': definition, '/p/models/item/gear.json': generated, '/p/models/item/stick.json': handheld });
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: '/p', output: '/out' });
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([{ source: '/p/items/gear.json', reason }]);
    expect(Object.keys(written).sort()).toEqual(['/out/models/item/gear.tessel', '/out/models/item/stick.tessel']);
  });
});

describe('images an import is given that no file could hold', () => {
  const java = JSON.stringify({ textures: { all: 'block/x' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { up: { texture: '#all' } } }] });

  it.each([
    ['empty', { data: '', width: 16, height: 16 }],
    ['larger than 8192', { data: MISSING_TEXTURE_PNG, width: 10000, height: 16 }],
    ['of a size no texture has', { data: MISSING_TEXTURE_PNG, width: 0, height: -5 }],
  ])('become the placeholder in a Java model when %s, instead of refusing it', async (_, image) => {
    const t = testApp();
    const result = await t.run('document.import_java', { json: java, images: { 'block/x': image } });
    expect(Object.values(t.state().textures).map((x) => x.data)).toEqual([MISSING_TEXTURE_PNG]);
    expect(result.id).toBeDefined();
  });

  it('are accepted by the Blockbench import too', async () => {
    const t = testApp();
    // No embedded image, so the one handed in is used.
    const project = JSON.parse(javaBlock);
    delete project.textures[0].source;
    await t.run('document.import_bbmodel', { text: JSON.stringify(project), name: 'lamp', images: { 0: { data: '', width: 10000, height: 16 } } });
    expect(Object.values(t.state().textures).map((x) => x.data)).toEqual([MISSING_TEXTURE_PNG]);
  });

  it('are accepted when their size is no number, in a Java model', async () => {
    const t = testApp();
    const images = { 'block/x': { data: MISSING_TEXTURE_PNG, width: 'wide', height: 1.5 } };
    await t.run('document.import_java', { json: java, images });
    // The size comes from the image header.
    expect(Object.values(t.state().textures)[0]).toMatchObject({ data: MISSING_TEXTURE_PNG, width: 16, height: 16 });
  });
});
