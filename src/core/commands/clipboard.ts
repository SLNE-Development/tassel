import { z } from 'zod';
import { FREE_ONLY } from '../formats';
import { objectClipboard } from '../objectClipboard';
import { resolveObjectIds } from '../refs';
import { requireOpenDocument } from './targeting';
import { projectToScene, addImported } from './importScene';
import { defineCommand, updateDocState, vec3, type CommandContext } from './registry';
import type { ImportedScene, Vec3 } from '../types';

/** The objects to paste: those of an open document, or what Ctrl+C took. */
function copied(ctx: CommandContext, fromDocumentId: string | undefined, refs: string[] | undefined): ImportedScene {
  if (fromDocumentId === undefined && refs === undefined) {
    const scene = objectClipboard();
    if (!scene) throw new Error('Nothing has been copied yet (Ctrl+C); give fromDocumentId and ids to copy from an open document');
    return scene;
  }
  if (fromDocumentId === undefined || refs === undefined) throw new Error('Give both fromDocumentId and ids, or neither to paste what was copied');
  const source = requireOpenDocument(ctx.get(), fromDocumentId);
  const ids = new Set(resolveObjectIds(source.state, refs));
  if (ids.size === 0) throw new Error('None of the given objects exist in the source document');
  return projectToScene(source.state, ids);
}

/**
 * The scene with every object (and its position keys) moved by `offset`. The keys of an object with a parent are in the
 * space of that parent, which moves by the offset itself (or is not copied, which addImported reports): they stay.
 */
function moved(scene: ImportedScene, offset: Vec3): ImportedScene {
  const add = (v: Vec3): Vec3 => [v[0] + offset[0], v[1] + offset[1], v[2] + offset[2]];
  return {
    ...scene,
    objects: scene.objects.map((object) => ({
      ...object,
      transform: { ...object.transform, position: add(object.transform.position) },
      ...(object.track?.position && object.parentKey === undefined ? { track: { ...object.track, position: object.track.position.map((k) => ({ ...k, value: add(k.value) })) } } : {}),
    })),
  };
}

/** Copy and paste of objects, also between documents (Ctrl+C / Ctrl+V). */
export const clipboardCommands = [
  defineCommand({
    id: 'scene.paste_from',
    title: 'Einfügen',
    description:
      'Copy objects into this document. Give fromDocumentId (an open document, it may be the same one) and ids, or neither to paste what the user copied last with Ctrl+C (the objects as they were then). Everything an object has comes along: modifiers, visibility, metadata, group structure, animation keys of the active clip (not the keys of bones or of other clips, see `warnings`; frames are converted to this document\'s fps, keeping the time in seconds), instance sets, asset links with their overrides and asset definitions (one the document already has, by file or content, is reused), and only the materials and textures the objects use (existing identical ones are reused). Parent links (scene.set_parent) among the copied objects are kept, with the bone an object is attached to and the armature a mesh is bound to (with its weights); a copy whose parent or armature is not copied has no parent link, and a mesh without its armature loses its weights (see `warnings`). Objects and modifiers get new ids, names are made unique, and the copies become the selection. A boolean modifier points at the copied target; a target that was not copied is kept if this document has it, otherwise cleared. What could not be carried over is listed in `warnings`. `offset` moves the copies (meters, in WORLD space). Returns { objects: [{ id, name }], groups, warnings, ... }.',
    params: z.object({
      fromDocumentId: z.string().min(1).optional().describe('The open document to copy from (see document_list).'),
      ids: z.array(z.string()).min(1).max(100000).optional().describe('Objects to copy (ids, names or globs, looked up in the source document).'),
      offset: vec3.optional().describe('Added to the position of every copy, in WORLD space (meters).'),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const source = copied(ctx, p.fromDocumentId, p.ids);
      const scene = p.offset ? moved(source, p.offset) : source;
      let result: unknown;
      updateDocState(ctx, (state) => {
        const added = addImported(state, scene, 'Kopie', { reuseMaterials: true, keepOutsideTargets: true });
        result = added.result;
        return added.state;
      });
      return result;
    },
  }),
];
