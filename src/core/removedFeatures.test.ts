import { describe, expect, it } from 'vitest';
import { testApp } from './minecraft/testing';
import { parseProject, serializeProject } from './project';
import { activeDoc } from './state';

const message = (kind: string) => `This file is ${kind} document. Tessel no longer supports this document type; the file was not changed. Tessel 0.3.0 can still open it.`;

/** Files as Tessel 0.3.0 wrote them (content cut down), and the name each one is refused with. */
const removed: [string, string, Record<string, unknown>][] = [
  ['episode', 'an Episode', { episode: { width: 1080, height: 1920, fps: 30, timing: { sentences: [], words: [] }, shots: [], status: 'draft' } }],
  ['series', 'a Series Format', { series: { name: 'Serie', styles: {}, intro: null, effects: [] } }],
  ['storyboard', 'a Storyboard', { storyboard: { episode: { shots: [] }, frames: [], status: 'draft' } }],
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
  const dropped = (count: string) => `The camera shot list (${count}) was dropped: Tessel no longer supports shot lists. The camera keyframes made from it are kept.`;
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
    expect(result.warnings).toEqual([dropped('1 shot')]);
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
