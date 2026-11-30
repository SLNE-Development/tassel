// Object metadata commands (core/meta.ts): tags such as { kind: 'baum', grundstueck: 11 } that replace meaning
// hidden in object names. Objects are found again with `where` filters and `@meta:` references.
import { z } from 'zod';
import { mergeMeta, metaKeys } from '../meta';
import { REFS_HINT, resolveObjectIds } from '../refs';
import type { SceneObject } from '../types';
import { defineCommand, docState, updateDocState } from './registry';

const metaValue = z.union([z.string(), z.number().finite(), z.boolean()]);

/** A `where` filter parameter (also used by scene.list_objects and instances.select). */
export const whereParam = z
  .record(
    z.string(),
    z.union([
      metaValue,
      z.array(metaValue),
      z.object({ exists: z.boolean().optional(), gt: z.number().optional(), gte: z.number().optional(), lt: z.number().optional(), lte: z.number().optional(), not: metaValue.optional() }),
    ]),
  )
  .describe(
    'Metadata filter, all keys must match: { key: value } (strings may be globs with * and ?; numbers and booleans also match their text), { key: [a, b] } = any of, { key: { exists: true } }, { key: { gt|gte|lt|lte: n } }, { key: { not: value } }.',
  );

export const META_HINT =
  'Objects can also be referenced by metadata anywhere ids are accepted: "@meta:kind=baum" (all objects whose meta.kind is "baum"; several conditions with commas, "key!=value", a bare "key" = has the key, globs allowed in values), and by asset: "@asset:Fenster" (all placed instances of that asset).';

export const metaCommands = [
  defineCommand({
    id: 'scene.set_meta',
    title: 'Metadaten setzen',
    description:
      `Set metadata (free key/value tags) on objects, e.g. { kind: "baum", viertel: "Wohngebiet Süd", grundstueck: 11 }. Values are strings, numbers or booleans; null removes a key. By default the keys are merged into the existing metadata; replace: true replaces it completely. ` +
      `Objects: ${REFS_HINT}; default the selection. ${META_HINT} Filter with scene.list_objects { where }. Returns the ids and their new metadata. One undo step.`,
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Objects: ${REFS_HINT}. Default: the selection.`),
      meta: z.record(z.string().min(1), metaValue.nullable()).describe('Keys to set (null removes the key).'),
      replace: z.boolean().default(false).describe('Replace all existing metadata instead of merging.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const ids = p.ids ? resolveObjectIds(state, p.ids) : [...state.selection];
      if (ids.length === 0) throw new Error('No objects given and nothing is selected');
      const updated: Record<string, SceneObject> = {};
      for (const id of ids) {
        const obj = state.objects[id];
        const meta = mergeMeta(obj.meta, p.meta, p.replace);
        const { meta: _old, ...rest } = obj;
        updated[id] = meta ? { ...rest, meta } : rest;
      }
      updateDocState(ctx, (s) => ({ ...s, objects: { ...s.objects, ...updated } }));
      return { ids, objects: ids.map((id) => ({ id, name: updated[id].name, meta: updated[id].meta ?? {} })) };
    },
  }),

  defineCommand({
    id: 'scene.list_meta',
    title: 'Metadaten auflisten',
    description: 'List the metadata keys used in the active document, each with the number of objects that have it and its distinct values (up to 50). Changes nothing.',
    params: z.object({}),
    history: false,
    run(ctx) {
      return { keys: metaKeys(docState(ctx)) };
    },
  }),
];
