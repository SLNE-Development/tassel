import type { Repairs } from './fileRepair';

// The one place that knows what this version of Tessel no longer reads from .tessel files (untrusted input).

/** Removed `documentFormat` values with their English display names. */
const removedFormats: Readonly<Record<string, string>> = {
  episode: 'Episode',
  series: 'Series Format',
  storyboard: 'Storyboard',
  set: 'Set',
  minecraft_item: 'Minecraft Item Definition',
};

/** Throws a readable error for a parsed project file of a removed document type; anything else passes. */
export function assertNoRemovedFeatures(raw: unknown): void {
  if (typeof raw !== 'object' || raw === null) return;
  const format = (raw as { documentFormat?: unknown }).documentFormat;
  if (typeof format !== 'string' || !Object.hasOwn(removedFormats, format)) return;
  const name = removedFormats[format];
  const article = /^[AEIOU]/.test(name) ? 'an' : 'a';
  throw new Error(`This file is ${article} ${name} document. Tessel no longer supports this document type; the file was not changed. Tessel 0.3.0 can still open it.`);
}

/** Object fields of removed features whose objects usually have no mesh of their own (it was generated from the field). */
const removedObjectKinds = [
  { field: 'particles', object: 'particle' },
  { field: 'setRef', object: 'set' },
] as const;

/** English words for the object kinds above. */
const objectWords = {
  particle: { one: 'particle object', many: 'particle objects', feature: 'particle systems' },
  set: { one: 'set inclusion', many: 'set inclusions', feature: 'sets' },
} as const;

const hasItems = (value: unknown) => Array.isArray(value) && value.length > 0;

/** Whether the `world` field of a file holds anything of the world tools. */
function hasWorldData(world: unknown): boolean {
  if (!isRecord(world)) return false;
  const { roads, terrain, water, buildingBlocks } = world;
  return (isRecord(roads) && (hasItems(roads.nodes) || hasItems(roads.edges))) || (isRecord(terrain) && Object.keys(terrain).length > 0) || hasItems(water) || hasItems(buildingBlocks);
}

/**
 * One thing that was taken out of a file, to be worded for the reader: `describeDropped` in English (command
 * results), the UI in its language. `names` are the first few object names (null = unnamed) of `count` objects.
 */
export type DroppedData =
  | { kind: 'factory_model' | 'zoom_chain' | 'world' }
  | { kind: 'shot_list' | 'set_shots' | 'figures'; count: number }
  | { kind: 'objects'; object: 'particle' | 'set'; removed: boolean; count: number; names: readonly (string | null)[] }
  // Not a removed feature: values of the file that had to be changed to open it (core/fileRepair.ts).
  | { kind: 'repaired'; what: keyof Repairs; count: number; names?: readonly string[] };

/** The entries for what was repaired, one per kind that occurred. */
export function repairedData(repairs: Repairs): DroppedData[] {
  return (Object.keys(repairs) as (keyof Repairs)[]).flatMap((what): DroppedData[] => {
    const value = repairs[what];
    if (typeof value === 'number') return value > 0 ? [{ kind: 'repaired', what, count: value }] : [];
    return value.length > 0 ? [{ kind: 'repaired', what, count: value.length, names: value.slice(0, MAX_NAMES) }] : [];
  });
}

/** Most object names one warning lists. */
const MAX_NAMES = 5;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const objectName = (object: Record<string, unknown>) => (typeof object.name === 'string' ? object.name.slice(0, 60) : null);

/** The English wording of a dropped entry, as command results report it (the UI's German texts are in src/i18n). */
export function describeDropped(entry: DroppedData): string {
  const shots = (count: number) => (count === 1 ? '1 shot' : `${count} shots`);
  switch (entry.kind) {
    case 'repaired': {
      const n = entry.count;
      return {
        numbers: `${n} ${n === 1 ? 'number that was' : 'numbers that were'} not finite became 0 (1 for scales).`,
        instance_keys: `${n} instance ${n === 1 ? 'key' : 'keys'} beyond the last frame ${n === 1 ? 'was' : 'were'} moved to it or dropped.`,
        flipbooks: `${n} texture ${n === 1 ? 'animation was' : 'animations were'} dropped: the image is no strip of square frames.`,
        image_sizes: `${n} texture ${n === 1 ? 'size was' : 'sizes were'} corrected to the size of the image.`,
        image_types: `${n} texture image ${n === 1 ? 'type was' : 'types were'} corrected to what the data is.`,
        rebuilt_images: `${n} texture ${n === 1 ? 'image was' : 'images were'} taken from the topmost visible paint layer (the other layers are not blended in), as the stored image could not be used.`,
        lost_layers: `${n} paint ${n === 1 ? 'layer was' : 'layers were'} dropped: unreadable or of another size than the texture.`,
        placeholders: `${n} texture ${n === 1 ? 'image' : 'images'} could not be read and became a placeholder (${(entry.names ?? []).map((name) => `"${name}"`).join(', ')}${n > (entry.names?.length ?? 0) ? ` and ${n - (entry.names?.length ?? 0)} more` : ''}).`,
        texts: `${n} too long ${n === 1 ? 'text' : 'texts'} of the change log ${n === 1 ? 'was' : 'were'} shortened.`,
      }[entry.what];
    }
    case 'factory_model':
      return 'This file is a Minecraft factory model. It was opened as a plain Minecraft Java model; the machine data (ports, footprint, facings) was dropped: Tessel no longer supports factory models.';
    case 'shot_list':
      return `The camera shot list (${shots(entry.count)}) was dropped: Tessel no longer supports shot lists.`;
    case 'set_shots':
      return `The set shots (${shots(entry.count)}) were dropped: Tessel no longer supports sets.`;
    case 'zoom_chain':
      return 'The zoom chain was dropped: Tessel no longer supports zoom chains.';
    case 'world':
      return 'The source data of the world tools (roads, terrain, water, building blocks) was dropped: Tessel no longer supports them. The objects they generated are kept as ordinary objects.';
    case 'figures':
      return `The figure rigs (${entry.count === 1 ? '1 figure' : `${entry.count} figures`}) were dropped: Tessel no longer supports figures. Their body parts are kept as ordinary objects with their materials, group and animation keys.`;
    case 'objects': {
      const { one, many, feature } = objectWords[entry.object];
      const names = entry.names.map((name) => (name === null ? '(unnamed)' : `"${name}"`)).join(', ');
      const more = entry.count - entry.names.length;
      const list = `${names}${more > 0 ? ` and ${more} more` : ''}`;
      const count = entry.count === 1 ? `1 ${one} was` : `${entry.count} ${many} were`;
      const kept = entry.count === 1 ? 'as an ordinary object because it has geometry of its own' : 'as ordinary objects because they have geometry of their own';
      return `${count} ${entry.removed ? 'removed' : `kept ${kept}`} (${list}): Tessel no longer supports ${feature}.`;
    }
  }
}

/** Whether a file object brings geometry: a mesh of its own (plain or compact) or the mesh of a placed asset. */
function hasGeometry(object: Record<string, unknown>): boolean {
  if (isRecord(object.asset)) return true;
  const mesh = object.mesh;
  if (!isRecord(mesh)) return false;
  // Plain meshes have the arrays `positions` / `faces`, compact ones (core/fileFormat.ts) the strings `p` / `f`.
  return [mesh.positions, mesh.faces, mesh.p, mesh.f].some((v) => (Array.isArray(v) || typeof v === 'string') && v.length > 0);
}

/**
 * Takes the removed data out of a parsed project file before it is read further (a factory model becomes a plain Java model), so
 * saving the document removes it from the file. `dropped` says what was taken out. Objects of removed
 * features without geometry are left out as a whole (the loader repairs references to them like any to a missing
 * object); those with geometry stay as ordinary objects. Returns
 * a copy where something was taken out. Never throws, whatever shape the file has.
 */
export function dropRemovedData(raw: unknown): { raw: unknown; dropped: DroppedData[] } {
  const dropped: DroppedData[] = [];
  if (!isRecord(raw)) return { raw, dropped };
  let kept = raw;
  // A factory model was a Minecraft Java model plus machine data; the project schema does not read `factory`.
  if (raw.documentFormat === 'minecraft_factory') {
    kept = { ...kept, documentFormat: 'minecraft_java' };
    dropped.push({ kind: 'factory_model' });
  }
  const shots = (raw.animation as { shots?: unknown } | null | undefined)?.shots;
  if (Array.isArray(shots) && shots.length > 0) dropped.push({ kind: 'shot_list', count: shots.length });
  const setShots = raw.setShots;
  if (Array.isArray(setShots) && setShots.length > 0) dropped.push({ kind: 'set_shots', count: setShots.length });
  if (isRecord(raw.zoomChain)) dropped.push({ kind: 'zoom_chain' });
  // The project schema does not read `world`; the generated objects are ordinary objects.
  if (hasWorldData(raw.world)) dropped.push({ kind: 'world' });
  // The rigs themselves need no filtering: the project schema does not read them.
  const figures = raw.figures;
  if (Array.isArray(figures) && figures.length > 0) dropped.push({ kind: 'figures', count: figures.length });
  for (const { field, object: kind } of removedObjectKinds) {
    if (!Array.isArray(kept.objects)) break;
    const gone: Record<string, unknown>[] = [];
    const ordinary: Record<string, unknown>[] = [];
    const objects = kept.objects.filter((object: unknown) => {
      // Only an actual settings object marks such an object; anything else in the field is ignored like any unknown key.
      if (!isRecord(object) || !isRecord(object[field])) return true;
      // The user's geometry is never thrown away; the field itself is dropped by the project schema.
      if (hasGeometry(object)) {
        ordinary.push(object);
        return true;
      }
      gone.push(object);
      return false;
    });
    const entry = (removed: boolean, found: readonly Record<string, unknown>[]): DroppedData => ({ kind: 'objects', object: kind, removed, count: found.length, names: found.slice(0, MAX_NAMES).map(objectName) });
    if (gone.length > 0) {
      kept = { ...kept, objects };
      dropped.push(entry(true, gone));
    }
    if (ordinary.length > 0) dropped.push(entry(false, ordinary));
  }
  return { raw: kept, dropped };
}
