import { z } from 'zod';
import { FREE_ONLY } from '../formats';
import { resolveObjectIds } from '../refs';
import { requireOpenDocument } from './targeting';
import { projectToScene, addImported } from './importScene';
import { defineCommand, updateDocState, vec3 } from './registry';
import type { ImportedScene } from '../types';

/** Copy and paste of objects, also between documents (Ctrl+C / Ctrl+V). */
export const clipboardCommands = [
  defineCommand({
    id: 'scene.paste_from',
    title: 'Einfügen',
    description:
      'Copy objects from an open document (fromDocumentId; it may be the same one) into this document, with their materials, textures, modifiers and group structure: what Ctrl+C / Ctrl+V do in the editor. Parent links (scene.set_parent) among the copied objects are kept; a copy whose parent is not copied has no parent (see `warnings`). Animation keys are not copied. Materials and textures the document already has are reused. The copies get fresh ids and unique names and become the selection. `offset` moves the copies (meters). Returns { objects: [{ id, name }], groups, ... }.',
    params: z.object({
      fromDocumentId: z.string().min(1).describe('The open document to copy from (see document_list).'),
      ids: z.array(z.string()).min(1).max(100000).describe('Objects to copy (ids, names or globs, looked up in the source document).'),
      offset: vec3.optional().describe('Added to the position of every copy, in WORLD space (meters).'),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const source = requireOpenDocument(ctx.get(), p.fromDocumentId);
      const ids = new Set(resolveObjectIds(source.state, p.ids));
      if (ids.size === 0) throw new Error('None of the given objects exist in the source document');
      const all = projectToScene(source.state);
      const scene: ImportedScene = {
        ...all,
        keepEmptyGroups: false,
        objects: all.objects
          .filter((object) => object.key !== undefined && ids.has(object.key))
          .map((object) =>
            p.offset
              ? { ...object, transform: { ...object.transform, position: [object.transform.position[0] + p.offset[0], object.transform.position[1] + p.offset[1], object.transform.position[2] + p.offset[2]] } }
              : object,
          ),
      };
      let result: unknown;
      updateDocState(ctx, (state) => {
        const added = addImported(state, scene, 'Kopie', { reuseMaterials: true });
        result = added.result;
        return added.state;
      });
      return result;
    },
  }),
];
