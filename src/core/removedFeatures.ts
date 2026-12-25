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

/**
 * Object fields of removed features whose objects usually have no mesh of their own (it was generated from the
 * field), with the English names used in the warnings.
 */
const removedObjectKinds = [
  { field: 'particles', one: 'particle object', many: 'particle objects', feature: 'particle systems' },
  { field: 'setRef', one: 'set inclusion', many: 'set inclusions', feature: 'sets' },
] as const;

const hasItems = (value: unknown) => Array.isArray(value) && value.length > 0;

/** Whether the `world` field of a file holds anything of the world tools. */
function hasWorldData(world: unknown): boolean {
  if (!isRecord(world)) return false;
  const { roads, terrain, water, buildingBlocks } = world;
  return (isRecord(roads) && (hasItems(roads.nodes) || hasItems(roads.edges))) || (isRecord(terrain) && Object.keys(terrain).length > 0) || hasItems(water) || hasItems(buildingBlocks);
}

/** Most object names one warning lists. */
const MAX_NAMES = 5;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function nameList(objects: readonly Record<string, unknown>[]): string {
  const names = objects.slice(0, MAX_NAMES).map((o) => (typeof o.name === 'string' ? `"${o.name.slice(0, 60)}"` : '(unnamed)'));
  const more = objects.length - names.length;
  return `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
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
 * saving the document removes it from the file. `warnings` (English) names what was dropped. Objects of removed
 * features without geometry are left out as a whole (the loader repairs references to them like any to a missing
 * object); those with geometry stay as ordinary objects. Returns
 * a copy where something was taken out. Never throws, whatever shape the file has.
 */
export function dropRemovedData(raw: unknown): { raw: unknown; warnings: string[] } {
  const warnings: string[] = [];
  if (!isRecord(raw)) return { raw, warnings };
  let kept = raw;
  // A factory model was a Minecraft Java model plus machine data; the project schema does not read `factory`.
  if (raw.documentFormat === 'minecraft_factory') {
    kept = { ...kept, documentFormat: 'minecraft_java' };
    warnings.push('This file is a Minecraft factory model. It was opened as a plain Minecraft Java model; the machine data (ports, footprint, facings) was dropped: Tessel no longer supports factory models.');
  }
  const shots = (raw.animation as { shots?: unknown } | null | undefined)?.shots;
  if (Array.isArray(shots) && shots.length > 0) {
    warnings.push(`The camera shot list (${shots.length === 1 ? '1 shot' : `${shots.length} shots`}) was dropped: Tessel no longer supports shot lists.`);
  }
  const setShots = raw.setShots;
  if (Array.isArray(setShots) && setShots.length > 0) {
    warnings.push(`The set shots (${setShots.length === 1 ? '1 shot' : `${setShots.length} shots`}) were dropped: Tessel no longer supports sets.`);
  }
  if (isRecord(raw.zoomChain)) warnings.push('The zoom chain was dropped: Tessel no longer supports zoom chains.');
  // The project schema does not read `world`; the generated objects are ordinary objects.
  if (hasWorldData(raw.world)) warnings.push('The source data of the world tools (roads, terrain, water, building blocks) was dropped: Tessel no longer supports them. The objects they generated are kept as ordinary objects.');
  // The rigs themselves need no filtering: the project schema does not read them.
  const figures = raw.figures;
  if (Array.isArray(figures) && figures.length > 0) {
    warnings.push(`The figure rigs (${figures.length === 1 ? '1 figure' : `${figures.length} figures`}) were dropped: Tessel no longer supports figures. Their body parts are kept as ordinary objects with their materials, group and animation keys.`);
  }
  for (const { field, one, many, feature } of removedObjectKinds) {
    if (!Array.isArray(kept.objects)) break;
    const dropped: Record<string, unknown>[] = [];
    const ordinary: Record<string, unknown>[] = [];
    const objects = kept.objects.filter((object: unknown) => {
      // Only an actual settings object marks such an object; anything else in the field is ignored like any unknown key.
      if (!isRecord(object) || !isRecord(object[field])) return true;
      // The user's geometry is never thrown away; the field itself is dropped by the project schema.
      if (hasGeometry(object)) {
        ordinary.push(object);
        return true;
      }
      dropped.push(object);
      return false;
    });
    const count = (n: number) => (n === 1 ? `1 ${one} was` : `${n} ${many} were`);
    if (dropped.length > 0) {
      kept = { ...kept, objects };
      warnings.push(`${count(dropped.length)} removed (${nameList(dropped)}): Tessel no longer supports ${feature}.`);
    }
    if (ordinary.length > 0) {
      const what = ordinary.length === 1 ? 'as an ordinary object because it has geometry of its own' : 'as ordinary objects because they have geometry of their own';
      warnings.push(`${count(ordinary.length)} kept ${what} (${nameList(ordinary)}): Tessel no longer supports ${feature}.`);
    }
  }
  return { raw: kept, warnings };
}
