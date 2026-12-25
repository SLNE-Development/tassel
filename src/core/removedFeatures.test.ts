import { describe, expect, it } from 'vitest';
import { sanitize } from '../ui/keymap';
import { parseLayout, reconcile } from '../ui/layout/model';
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

describe('stored settings that name removed actions or panels', () => {
  it('keeps them harmlessly', () => {
    expect(sanitize({ 'studio.new_episode': ['Ctrl+E'] })).toEqual({ 'studio.new_episode': ['Ctrl+E'] });
    const layout = parseLayout({
      version: 1,
      left: [],
      right: [{ id: 'c', width: 280, groups: [{ id: 'g', panels: ['episode'], active: 'episode', weight: 1 }] }],
      closed: {},
      known: ['episode'],
    })!;
    expect(() => reconcile(layout, [])).not.toThrow();
  });
});
