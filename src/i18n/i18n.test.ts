import { describe, expect, it } from 'vitest';
import { commands } from '../core/commands';
import { de } from './de';
import { commandTitles, en } from './en';
import { describeDropped, type DroppedData } from '../core/removedFeatures';
import { documentName } from './index';

/** All texts of a dictionary by dotted path. */
function texts(node: unknown, path = ''): [string, unknown][] {
  if (typeof node !== 'object' || node === null) return [[path, node]];
  return Object.entries(node).flatMap(([key, value]) => texts(value, path ? `${path}.${key}` : key));
}

describe('i18n', () => {
  it('has an English title for every command in the registry', () => {
    const missing = commands.map((c) => c.id).filter((id) => !commandTitles[id]);
    expect(missing, `Add English titles to commandTitles in src/i18n/en.ts for: ${missing.join(', ')}`).toEqual([]);
  });

  it('has no English titles for commands that do not exist', () => {
    const ids = new Set(commands.map((c) => c.id));
    const stale = Object.keys(commandTitles).filter((id) => !ids.has(id));
    expect(stale, `Remove from commandTitles in src/i18n/en.ts: ${stale.join(', ')}`).toEqual([]);
  });

  it('has the same texts in both languages, none of them empty', () => {
    const shape = (dictionary: unknown) => texts(dictionary).map(([path, text]) => `${path}: ${typeof text}`);
    expect(shape(en)).toEqual(shape(de));
    for (const [path, text] of [...texts(de), ...texts(en)]) expect(text, path).not.toBe('');
  });

  it('forms plurals and formats numbers per language', () => {
    expect(de.status.objects(1)).toBe('1 Objekt');
    expect(de.status.objects(1234)).toBe('1.234 Objekte');
    expect(en.status.objects(1)).toBe('1 object');
    expect(en.status.objects(1234)).toBe('1,234 objects');
    expect(de.status.elementsSelected(1, 1, 'vertex')).toBe('1 von 1 Eckpunkt ausgewählt');
    expect(de.status.elementsSelected(3, 8, 'vertex')).toBe('3 von 8 Eckpunkten ausgewählt');
    expect(en.status.elementsSelected(3, 8, 'vertex')).toBe('3 of 8 vertices selected');
    expect(de.status.andMore(1)).toBe(' und 1 weiteres');
    expect(en.status.andMore(2)).toBe(' and 2 more');
    expect(de.dialogs.quitText(['A'])).toBe('„A“ hat ungespeicherte Änderungen. Beim Beenden gehen sie verloren.');
    expect(en.dialogs.quitText(['A', 'B'])).toBe('2 documents have unsaved changes: A, B. They will be lost if you quit.');
  });

  it('shows documents that still carry the default name under the translated label', () => {
    expect(documentName({ name: 'Untitled', filePath: null }, de)).toBe('Unbenannt');
    expect(documentName({ name: 'Untitled.002', filePath: null }, de)).toBe('Unbenannt.002');
    expect(documentName({ name: 'Untitled', filePath: null }, en)).toBe('Untitled');
    expect(documentName({ name: 'Untitled', filePath: 'C:/a/Untitled.tessel' }, de)).toBe('Untitled');
    expect(documentName({ name: 'Untitled house', filePath: null }, de)).toBe('Untitled house');
  });
});

describe('dropped content', () => {
  const texts = (entry: DroppedData) => [de.files.dropped(entry), en.files.dropped(entry)];

  it('is named in German, with singular and plural', () => {
    expect(de.files.dropped({ kind: 'factory_model' })).toContain('Factory-Modell');
    expect(de.files.dropped({ kind: 'shot_list', count: 1 })).toBe('Die Kamera-Shotliste (1 Shot) wurde verworfen: Tessel unterstützt keine Shotlisten mehr.');
    expect(de.files.dropped({ kind: 'shot_list', count: 2 })).toContain('(2 Shots)');
    expect(de.files.dropped({ kind: 'set_shots', count: 1 })).toContain('(1 Shot)');
    expect(de.files.dropped({ kind: 'zoom_chain' })).toContain('Zoomkette');
    expect(de.files.dropped({ kind: 'world' })).toContain('Straßen, Gelände, Wasser, Baublöcke');
    expect(de.files.dropped({ kind: 'figures', count: 1 })).toContain('(1 Figur)');
    expect(de.files.dropped({ kind: 'figures', count: 3 })).toContain('(3 Figuren)');
    expect(de.files.dropped({ kind: 'objects', object: 'particle', removed: true, count: 1, names: ['Rauch'] })).toBe(
      '1 Partikelobjekt wurde entfernt („Rauch“): Tessel unterstützt keine Partikelsysteme mehr.',
    );
    expect(de.files.dropped({ kind: 'objects', object: 'particle', removed: false, count: 1, names: [null] })).toBe(
      '1 Partikelobjekt bleibt als gewöhnliches Objekt erhalten, weil es eigene Geometrie hat ((ohne Namen)): Tessel unterstützt keine Partikelsysteme mehr.',
    );
    expect(de.files.dropped({ kind: 'objects', object: 'set', removed: true, count: 7, names: ['a', 'b', 'c', 'd', 'e'] })).toBe(
      '7 Set-Einbindungen wurden entfernt („a“, „b“, „c“, „d“, „e“ und 2 weitere): Tessel unterstützt keine Sets mehr.',
    );
    expect(de.files.dropped({ kind: 'objects', object: 'set', removed: false, count: 2, names: ['a', 'b'] })).toContain('2 Set-Einbindungen bleiben als gewöhnliche Objekte erhalten, weil sie eigene Geometrie haben');
  });

  it('is named in English as in the command results', () => {
    for (const entry of [{ kind: 'zoom_chain' }, { kind: 'figures', count: 2 }] as DroppedData[]) {
      const [german, english] = texts(entry);
      expect(english).toBe(describeDropped(entry));
      expect(german).not.toBe(english);
    }
  });
});
