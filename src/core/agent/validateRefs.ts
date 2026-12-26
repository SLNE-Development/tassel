// Reference checks for app.validate_commands (and so for batch validateOnly): do the object, group and
// material references of a list of commands resolve - against the document as it is now plus everything the
// commands before them create by name? DOM-free and pure: nothing is run.
import { ASSET_PREFIX, META_PREFIX } from '../meta';
import { DEFAULT_CLIP_NAME, IMPLICIT_CLIP_ID, orderedClips } from '../clips';
import { globMatcher, isGlob } from '../refs';
import type { DocState } from '../types';

type Kind = 'object' | 'group' | 'material' | 'clip';

/** One reference problem: `certain` when the real run would fail there, else only possibly (see `uncertain`). */
export interface RefProblem {
  index: number;
  message: string;
  certain: boolean;
}

/** The text batch puts in place of a `$label` reference while validating (src-tauri/src/batch.rs PLACEHOLDER). */
export const BATCH_PLACEHOLDER = 'reference';

/** Names (and ids) known per kind while walking through the commands. */
class Known {
  readonly ids: Record<Kind, Set<string>> = { object: new Set(), group: new Set(), material: new Set(), clip: new Set() };
  readonly names: Record<Kind, string[]> = { object: [], group: [], material: [], clip: [] };
  /** After a command that creates things whose names cannot be predicted, a missing name is only "maybe". */
  uncertain: Record<Kind, boolean> = { object: false, group: false, material: false, clip: false };

  constructor(state: DocState | null) {
    if (!state) {
      this.uncertain = { object: true, group: true, material: true, clip: true };
      return;
    }
    // A document without clip data has the one clip "Animation" (core/clips.ts).
    const clips = orderedClips(state);
    for (const clip of clips.length > 0 ? clips : [{ clip: undefined }]) {
      this.ids.clip.add(clip.clip?.id ?? IMPLICIT_CLIP_ID);
      this.names.clip.push(clip.clip?.name ?? DEFAULT_CLIP_NAME);
    }
    for (const id of state.order) {
      this.ids.object.add(id);
      this.names.object.push(state.objects[id].name);
    }
    for (const id of state.groupOrder) {
      this.ids.group.add(id);
      this.names.group.push(state.groups[id].name);
    }
    for (const [id, material] of Object.entries(state.materials)) {
      this.ids.material.add(id);
      this.names.material.push(material.name);
    }
  }

  matches(kind: Kind, ref: string): number {
    if (this.ids[kind].has(ref)) return 1;
    const exact = this.names[kind].filter((n) => n === ref).length;
    // Clip names are found in any case (core/clips.ts findClip); there are no patterns for clips.
    if (kind === 'clip') return exact > 0 ? exact : this.names.clip.filter((n) => n.toLowerCase() === ref.toLowerCase()).length;
    if (exact > 0 || !isGlob(ref)) return exact;
    const match = globMatcher(ref);
    return this.names[kind].filter(match).length;
  }

  add(kind: Kind, name: unknown) {
    if (typeof name === 'string' && name !== '') this.names[kind].push(name);
  }
}

/** Parameter keys that hold references, per kind; `list` keys hold arrays of references. */
const OBJECT_LISTS = ['ids', 'objectIds', 'onlyIds', 'hideIds', 'sourceIds', 'includeIds', 'highlight'];
const OBJECT_SINGLE = ['objectId', 'targetId', 'parentObjectId', 'armatureId', 'meshId'];
const GROUP_SINGLE = ['groupId', 'targetGroupId', 'parentId'];
const GROUP_LISTS = ['groupIds'];
const MATERIAL_SINGLE = ['materialId'];

/** Commands whose `id` parameter names an object / group / material. */
function idKind(command: string): Kind | null {
  if (command.startsWith('group.')) return command === 'group.create' ? null : 'group';
  if (command.startsWith('material.')) return command === 'material.create' || command === 'material.import' ? null : 'material';
  if (['scene.get_object', 'scene.rename_object', 'edit.enter', 'armature.get', 'skin.get_weights', 'skin.set_weights'].includes(command)) return 'object';
  return null;
}

/** Commands that create objects / groups / materials named by a parameter (`name`, or the names of `items`). */
function created(command: string, params: Record<string, unknown>): { kind: Kind; names: unknown[] } | null {
  switch (command) {
    case 'scene.add_mesh':
    case 'scene.add_tube':
    case 'scene.add_text':
    case 'scene.upsert_mesh':
      return { kind: 'object', names: [params.name ?? (command === 'scene.add_mesh' ? 'Netz' : undefined)] };
    case 'scene.add_primitive':
    case 'scene.add_empty':
    case 'armature.create':
    case 'asset.place':
    case 'scene.rename_object':
      return { kind: 'object', names: [params.name] };
    case 'scene.add_meshes':
      return { kind: 'object', names: Array.isArray(params.items) ? params.items.map((i) => (i as Record<string, unknown> | null)?.name ?? 'Netz') : [] };
    case 'group.sync':
      return { kind: 'object', names: Array.isArray(params.objects) ? params.objects.map((i) => (i as Record<string, unknown> | null)?.name) : [] };
    case 'group.create':
      return { kind: 'group', names: [params.name] };
    case 'material.create':
      return { kind: 'material', names: [params.name] };
    case 'clip.create':
    case 'clip.duplicate':
    case 'clip.rename':
      return { kind: 'clip', names: [params.name] };
    default:
      return null;
  }
}

/**
 * Commands that may create things under names that cannot be predicted from their params (imports, copies,
 * scripts, everything not listed in `created`). After them, a reference that matches nothing is only a warning.
 */
function createsUnpredictable(command: string, made: { kind: Kind; names: unknown[] } | null): Kind[] {
  // A creating command without a name gets a default name (made unique), which is not known here.
  if (made) return made.names.some((n) => typeof n !== 'string' || n === '') ? [made.kind] : [];
  if (/^(scene\.(duplicate|mirror|boolean|place)|asset\.(define|generate)|import\.|file\.|document\.load|script\.|cuboid\.add|material\.(import|duplicate)|minecraft\.)/.test(command)) {
    return ['object', 'group', 'material', 'clip'];
  }
  if (/\.(add|create|duplicate|import|load|new)/.test(command)) return ['object', 'group', 'material'];
  return [];
}

/** True for values that are not references to check: placeholders, `$label` text, empty strings. */
function skipped(value: string): boolean {
  // `@meta:` / `@asset:` selectors resolve against objects that may only exist after earlier commands.
  return value === BATCH_PLACEHOLDER || value.startsWith('$') || value === '' || value.startsWith(META_PREFIX) || value.startsWith(ASSET_PREFIX);
}

const quote = (text: string) => JSON.stringify(text.length > 60 ? `${text.slice(0, 57)}...` : text);

/**
 * Walks through the commands in order and reports references that resolve to nothing. `stateFor(documentId)`
 * gives the state of the document a command acts on (undefined documentId: the active one), or null when it
 * is not known (then nothing is certain). Names created by earlier commands (scene.add_mesh `name`,
 * scene.add_meshes `items[].name`, group.create `name`, ...) count as existing.
 */
export function checkReferences(commands: readonly { command: string; params: unknown }[], stateFor: (documentId: string | undefined) => DocState | null): RefProblem[] {
  const docs = new Map<string, Known>();
  const knownFor = (documentId: string | undefined) => {
    const key = documentId ?? '';
    let known = docs.get(key);
    if (!known) docs.set(key, (known = new Known(stateFor(documentId))));
    return known;
  };
  const problems: RefProblem[] = [];
  commands.forEach(({ command, params: raw }, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return;
    const params = raw as Record<string, unknown>;
    const documentId = typeof params.documentId === 'string' ? params.documentId : undefined;
    if (documentId !== undefined && skipped(documentId)) return;
    const known = knownFor(documentId);
    const check = (kind: Kind, value: unknown, key: string) => {
      if (typeof value !== 'string' || skipped(value)) return;
      if (known.matches(kind, value) > 0) return;
      const certain = !known.uncertain[kind];
      const what = isGlob(value) ? `the pattern ${quote(value)} matches no ${kind}` : `no ${kind} has the id or name ${quote(value)}`;
      problems.push({
        index,
        certain,
        message: `${command}: ${key}: ${what}${certain ? ' in the document, and no earlier command in this list creates one' : ' yet (an earlier command may create it under a name that is not known in advance)'}`,
      });
    };
    const checkList = (kind: Kind, value: unknown, key: string) => {
      if (Array.isArray(value)) value.forEach((v, i) => check(kind, v, `${key}[${i}]`));
    };
    // instances.* take instance ids (of a set), not object references, in `ids`.
    const instanceCommand = command.startsWith('instances.');
    for (const key of OBJECT_LISTS) if (!instanceCommand) checkList('object', params[key], key);
    if (Array.isArray(params.fit)) checkList('object', params.fit, 'fit');
    for (const key of OBJECT_SINGLE) check('object', params[key], key);
    // group.sync creates its group when it does not exist yet.
    if (command === 'group.sync') known.add('group', params.groupId);
    for (const key of GROUP_SINGLE) check('group', params[key], key);
    for (const key of GROUP_LISTS) checkList('group', params[key], key);
    for (const key of MATERIAL_SINGLE) check('material', params[key], key);
    // Clips: `clip` of clip.* commands, `clips` of the glTF exports.
    if (command.startsWith('clip.')) check('clip', params.clip, 'clip');
    if (command === 'export.file' || command === 'export.gltf') checkList('clip', params.clips, 'clips');
    const kind = idKind(command);
    if (kind) check(kind, params.id, 'id');
    if (Array.isArray(params.items) && ['scene.set_transform', 'anim.set_pose'].includes(command)) {
      params.items.forEach((item, i) => check('object', (item as Record<string, unknown> | null)?.id, `items[${i}].id`));
    }

    const made = created(command, params);
    if (made) for (const name of made.names) known.add(made.kind, name);
    for (const k of createsUnpredictable(command, made)) known.uncertain[k] = true;
  });
  return problems;
}
