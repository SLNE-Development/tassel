// Document formats: what kind of model a document is, and which commands work in which kind.
// A 'free' document is a general 3D model (polygon meshes, modifiers, materials, animation); a
// 'minecraft_java' document is a Minecraft Java block/item model built from cuboid elements; a 'minecraft_factory'
// document is a Minecraft Java model too (everything that works there works here) plus a machine definition with
// ports for a server plugin (core/minecraft/factory).
import type { DocFormat, DocState } from './types';

export { docFormats, type DocFormat } from './types';
import { docFormats as allFormats } from './types';

export function docFormat(state: Pick<DocState, 'format'>): DocFormat {
  return state.format ?? 'free';
}

/** Whether the document is a Minecraft Java model: a plain one or a factory model, which extends it. */
export const isMinecraft = (state: Pick<DocState, 'format'>): boolean => isMinecraftFormat(docFormat(state));
export const isMinecraftFormat = (format: DocFormat): boolean => format === 'minecraft_java' || format === 'minecraft_factory';
export const isFactory = (state: Pick<DocState, 'format'>): boolean => docFormat(state) === 'minecraft_factory';

/** A Minecraft item model definition document (no scene objects; see core/minecraft/items). */
export const isItemDefinition = (state: Pick<DocState, 'format'>): boolean => docFormat(state) === 'minecraft_item';

/** English name of a format, for error messages and MCP descriptions. */
export const formatNames: Record<DocFormat, string> = {
  free: 'Free model',
  minecraft_java: 'Minecraft Java Block/Item',
  minecraft_item: 'Minecraft Item Definition',
  minecraft_factory: 'Minecraft Factory Model',
  set: 'Set',
  episode: 'Episode',
  series: 'Series Format',
  storyboard: 'Storyboard',
};

/** Video production documents (core/studio): no scene of their own, an editor of their own. */
export const isStudioFormat = (format: DocFormat): boolean => format === 'episode' || format === 'series' || format === 'storyboard';
export const EPISODE_ONLY: readonly DocFormat[] = ['episode'];
export const SERIES_ONLY: readonly DocFormat[] = ['series'];
export const STORYBOARD_ONLY: readonly DocFormat[] = ['storyboard'];
/** Formats with free-form polygon objects (free models and whatever scene formats are added): not Minecraft, not studio documents. */
export const FREE_SCENE_FORMATS: readonly DocFormat[] = allFormats.filter((f) => !isMinecraftFormat(f) && f !== 'minecraft_item' && !isStudioFormat(f));

export const FREE_ONLY: readonly DocFormat[] = ['free'];
/** Set documents only (set outputs, parameters, map building). */
export const SET_ONLY: readonly DocFormat[] = ['set'];
/** Whether the document is a set (core/sets). */
export const isSet = (state: Pick<DocState, 'format'>): boolean => docFormat(state) === 'set';
/** Minecraft Java models: plain ones and factory models, which extend them. */
export const MINECRAFT_ONLY: readonly DocFormat[] = ['minecraft_java', 'minecraft_factory'];
export const FACTORY_ONLY: readonly DocFormat[] = ['minecraft_factory'];
export const ITEM_DEFINITION_ONLY: readonly DocFormat[] = ['minecraft_item'];
/** The formats that hold a 3D scene (objects, groups, textures): everything but item definitions. */
export const MODEL_FORMATS: readonly DocFormat[] = ['free', 'minecraft_java', 'minecraft_factory', 'set'];

/**
 * Command prefixes that work in item definition documents too, although those have no scene: documents,
 * history, preferences, the Minecraft assets source and the view (the preview of the chosen model).
 * Every other command that declares no formats only works in documents with a scene.
 */
const SCENELESS_PREFIXES = ['app.', 'assets.', 'document.', 'history.', 'preferences.', 'font.', 'view.', 'job.', 'jobs.'];
/**
 * Single commands that also work there: export.file writes an item definition as .json; the set commands
 * that create, open or list set documents do not need a scene in the active one.
 */
const SCENELESS_IDS = ['export.file', 'set.new', 'set.open', 'set.list', 'set.reload', 'set.list_outputs', 'set.render_frame'];

/**
 * Formats of the commands that do not declare `formats` themselves, by id prefix or full id. Commands of
 * a prefix that is not listed work in every format. Keeping the list here (rather than on every
 * definition) makes the split between the formats reviewable in one place.
 */
const formatsByCommand: Readonly<Record<string, readonly DocFormat[]>> = {
  // Polygon modeling: edit mode, mesh operations, UV unwrapping, modifiers.
  'edit.': FREE_ONLY,
  'mesh.': FREE_ONLY,
  'uv.': FREE_ONLY,
  'modifier.': FREE_ONLY,
  // PBR materials, baking, keyframe animation and video. (Texture painting, paint.*, works in every format.)
  'material.': FREE_ONLY,
  'bake.': FREE_ONLY,
  'anim.': FREE_ONLY,
  'render.video': FREE_ONLY,
  'texture.normal_from_height': FREE_ONLY,
  // Free-form objects: primitives, text, tubes, raw meshes, booleans, smoothing, baking transforms.
  'scene.add_primitive': FREE_ONLY,
  'scene.add_text': FREE_ONLY,
  'scene.add_tube': FREE_ONLY,
  'scene.add_mesh': FREE_ONLY,
  'scene.boolean': FREE_ONLY,
  'scene.set_smooth': FREE_ONLY,
  'scene.apply_transform': FREE_ONLY,
  'scene.mirror_objects': FREE_ONLY,
  // Minecraft cuboid elements and model settings.
  'cuboid.': MINECRAFT_ONLY,
  'minecraft.': MINECRAFT_ONLY,
  // Factory machine definition: ports, footprint, facings.
  'factory.': FACTORY_ONLY,
  // Minecraft item model definitions.
  'item.': ITEM_DEFINITION_ONLY,
};

/** The formats a command works in; undefined = every format. `declared` is the command's own `formats`. */
export function commandFormats(id: string, declared?: readonly DocFormat[]): readonly DocFormat[] | undefined {
  if (declared) return declared;
  if (Object.hasOwn(formatsByCommand, id)) return formatsByCommand[id];
  const prefix = id.slice(0, id.indexOf('.') + 1);
  if (prefix && Object.hasOwn(formatsByCommand, prefix)) return formatsByCommand[prefix];
  return SCENELESS_PREFIXES.includes(prefix) || SCENELESS_IDS.includes(id) ? undefined : MODEL_FORMATS;
}

export function commandAllowedIn(id: string, declared: readonly DocFormat[] | undefined, format: DocFormat): boolean {
  const formats = commandFormats(id, declared);
  return !formats || formatListIncludes(formats, format);
}

/**
 * Whether a list of formats admits a document of `format`. A set is a free 3D scene with set settings on top,
 * so everything that works in free models works in sets too.
 */
export function formatListIncludes(formats: readonly DocFormat[], format: DocFormat): boolean {
  return formats.includes(format) || (format === 'set' && formats.includes('free'));
}

/** The sentence MCP descriptions start with for commands that only work in some formats, or ''. */
export function formatNote(id: string, declared?: readonly DocFormat[]): string {
  const formats = commandFormats(id, declared);
  // Scene commands do not say that they skip item definitions: those documents name their own item_* tools.
  if (!formats || formats === MODEL_FORMATS || formats.length === allFormats.length) return '';
  return `Only in ${formats.map((f) => formatNames[f]).join(' or ')} documents (see document_list "format"). `;
}

export function formatError(id: string, declared: readonly DocFormat[] | undefined, format: DocFormat, docName: string): Error {
  const formats = commandFormats(id, declared) ?? [];
  return new Error(
    `${id} is not available in ${formatNames[format]} documents: it only works in ${formats.map((f) => formatNames[f]).join(' or ')} documents, and "${docName}" is a ${formatNames[format]} document.`,
  );
}
