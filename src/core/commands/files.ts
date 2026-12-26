import { z } from 'zod';
import { shownLaterInClips } from '../animationShown';
import { flattenAssets } from '../assets/model';
import { pickClips } from '../clips';
import { isMinecraft } from '../formats';
import { exportJavaModel } from '../minecraft/javaExport';
import { reportDropped } from '../droppedData';
import { parseProject } from '../project';
import type { DroppedData } from '../removedFeatures';
import { resolveGroupId } from '../refs';
import { activeDoc } from '../state';
import { exportFormats, importFormats, importHierarchies } from '../types';
import type { ExportFormat, ImportedScene } from '../types';
import { addImported, addMaterials, projectToScene } from './importScene';
import { defineCommand, docState, updateDocState, type CommandContext } from './registry';

export { addImported } from './importScene';

/** Upper limit for an imported file: 256 MB of base64 (192 MB on disk). */
export const MAX_IMPORT_BASE64 = 256 * 1024 * 1024;

async function exportFile(ctx: CommandContext, format: ExportFormat, selectionOnly: boolean, name?: string, animations = true, clips?: readonly string[]) {
  const state = docState(ctx);
  if (format === 'json') {
    // Minecraft Java model: written by core itself; the export flag of elements decides, not visibility.
    if (!isMinecraft(state)) throw new Error('json (Minecraft Java model) can only be exported from a Minecraft Java document; this document is a Free model');
    if (selectionOnly && state.selection.length === 0) throw new Error('Nothing is selected');
    const fileName = state.java!.fileName;
    return { format, text: exportJavaModel(state, selectionOnly ? { ids: state.selection } : {}), fileName: `${fileName}.json` };
  }
  if (!ctx.services.exporter) throw new Error('The exporter is not ready yet');
  if (selectionOnly && state.selection.length === 0) throw new Error('Nothing is selected');
  const ids = selectionOnly ? state.selection : state.order;
  // glTF also writes hidden objects that a key of the animation shows.
  const gltf = format === 'glb' || format === 'gltf';
  const picked = gltf && animations ? pickClips(state, clips) : [];
  if (!ids.some((id) => state.objects[id]?.visible) && !(gltf && animations && shownLaterInClips(state, ids, picked).length > 0)) {
    throw new Error(selectionOnly ? 'Nothing to export: all selected objects are hidden' : 'Nothing to export: the document has no visible objects');
  }
  // Placed assets and instance sets are written as plain objects (one per part and instance; core/assets).
  const flat = flattenAssets(state);
  const result = await ctx.services.exporter.export(flat, {
    format,
    ids: selectionOnly ? flat.selection : undefined,
    name: name ?? activeDoc(ctx.get()).name,
    source: state,
    sourceIds: selectionOnly ? state.selection : undefined,
    animations,
    ...(clips ? { clips } : {}),
  });
  return { format, ...result };
}

const clipsParam = z
  .array(z.string().min(1))
  .min(1)
  .optional()
  .describe('glb and gltf: which clips to write, by id or name (clip.list), e.g. ["Walk", "Run"]; at least one. Default: all clips, in their order. Ignored (also unknown names) when animations is false; use animations false for no clips.');

const finiteVec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

/** Base64 of a UTF-8 text file -> the text. */
function utf8FromBase64(base64: string): string {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error('The file data is not valid base64');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** File name without folder and extension. */
function stem(name: string): string {
  const fileName = name.split(/[\\/]/).pop() ?? name;
  const dot = fileName.lastIndexOf('.');
  return (dot > 0 ? fileName.slice(0, dot) : fileName).trim();
}

const formatNotes =
  'glb = binary glTF 2.0 in one file (usually what you want); gltf = glTF JSON text with everything embedded as base64 (about a third larger); obj = Wavefront OBJ with polygons kept as polygons, in world space, plus mtl (material library text), mtlName and files (the texture images as { name, base64 }) that belong next to the .obj; stl = binary STL, triangles in world space, no materials or UVs; ply = binary PLY, triangles in world space with normals and UVs, no materials; usdz = USD archive for AR viewers, textures re-encoded and limited to 4096 px; json = Minecraft Java block/item model (Minecraft Java documents only): the model JSON as text, written for the target version of the document, with every cuboid element whose export flag is on (visibility does not matter), textures as resource locations, and fileName (the model file name). Transparency of materials: glb and gltf keep alphaMode, opacity, alphaCutoff and doubleSided (the cutoff only of cutout materials); usdz takes opacity and cutout, not doubleSided; obj writes d and, where the base colour image has transparent pixels, a greyscale map_d image of its alpha, with a cutout\'s cutoff baked into it as black and white';

export const fileCommands = [
  defineCommand({
    id: 'export.file',
    title: 'Exportieren',
    description: `Export the active document in a 3D file format and return the file data: base64 for the binary formats (glb, stl, ply, usdz), text for gltf and obj. Usually you want the file_export tool instead, which writes the file to disk; this command returns the whole file, which is large (every texture is included in glb, gltf and usdz, so expect at least the sum of the texture sizes) and will flood your context. Exported are the visible objects (or the visible selected ones with selectionOnly) as they look after their modifiers, with transforms, flat or smooth normals (smooth ones honour sharp edges, autoSmooth and weightedNormals: corners that get different normals become separate vertices), UVs, materials and textures as far as the format has them; objects without a material get a default grey one. Groups become parent nodes in glb, gltf and usdz. glb and gltf also keep parents (scene.set_parent) as child nodes with local transforms and empties as nodes without a mesh; a parent that is hidden or not selected becomes such a node too, so that its children keep their place (imported again, it is a visible empty). (A document whose only visible objects are empties without parent or children is not exported.) glb and gltf also contain the keyframe animation (anim.*) as one glTF animation per clip, named after the clip (unique names) in the order of the clips (clip.list; a document with one clip has one animation called "Animation"; animations false leaves them all out, clips limits them; a clip with nothing to export is left out with a warning): position, rotation (quaternions on the same path as the editor) and scale of every animated object, step / linear / smooth keys reproduced (smooth rotations and anything below a stretched parent are sampled per frame), its duration is frameCount / fps (keys after frameCount are cut, the value at frameCount is the last key, so a key on frame frameCount closes a loop), visibility is written as a scale of 0 on the mesh (the real scale is noted for the import), and hidden objects that a key shows are written too. Armatures (armature.*) become a glTF skin in glb and gltf: the armature is a node with its bones as child nodes in their pose, a bound mesh (skin.bind) is written in its rest shape with JOINTS_0 and WEIGHTS_0 and the inverse bind matrices, so engines deform it themselves; bone keys (pose.set with frame) become channels on the bone nodes in every clip, and a clip with rootMotion "remove" takes the horizontal movement of the root bone (armature.set_root_bone) or root object (scene.set_root) out of the file and notes it in the animation's extras. obj, stl, ply and usdz contain the posed mesh. The result has warnings (strings) for what could not be written: camera keys, animation of single instances, visibility keys of empties, an animation in which nothing visible moves, any animation in obj, stl, ply and usdz, which hold the static pose only, and for skins: a non-uniform armature scale, a posed bone with a non-uniform scale above other bones, objects attached to a bone (written at their static place), keys on a bound mesh itself, an armature with scale 0 (its mesh is written posed without a skin) and root motion that cannot be removed. A primitive whose material has a normal map and whose mesh has UVs also gets a TANGENT attribute (MikkTSpace, unit xyz and w = ±1, the tangents the normal maps of bake.normal are made for; xyz and w are those of the mesh itself, the same for every node that shows it, mirrored or not, as the glTF spec defines the bitangent), so that other applications shade the map as the viewport does (a few viewers that build the bitangent from world-space vectors without the sign of the node's determinant, such as three.js GLTFLoader, show a mirrored node with an inverted bitangent); without a normal map nothing is added. Node names in glb and gltf are the object names; where several would become equal in other applications, all but one get a number and the original name is noted in the extras. glb and gltf bring all names back exactly on import and, besides the triangles every glTF has, note each mesh's polygons, its marked seams and sharp edges and its autoSmooth / weightedNormals in the primitive's extras (tessel.polygons, tessel.edges, tessel.shading), so that importing the file into Tessel again (import.file, scene_place_model) gives the same quads and n-gons with their UVs and marked edges back and objects without a material stay without one; other applications ignore the note. Formats: ${formatNotes}. name is the file name without extension that obj uses for its side files (default: the document name).`,
    params: z.object({
      format: z.enum(exportFormats),
      selectionOnly: z.boolean().default(false),
      name: z.string().min(1).optional().describe('File name without extension, used by obj to name its .mtl and image files.'),
      animations: z.boolean().default(true).describe('glb and gltf: write the keyframe animation (anim.*) as glTF animations, one per clip. false = the static pose only. Other formats never contain it.'),
      clips: clipsParam,
    }),
    run(ctx, p) {
      return exportFile(ctx, p.format, p.selectionOnly, p.name, p.animations, p.clips);
    },
  }),

  defineCommand({
    id: 'export.gltf',
    title: 'Als glTF exportieren',
    description:
      'Export the active document as glTF and return the data (GLB as base64, or glTF JSON text). Same as export.file with format glb or gltf; usually you want the file_export tool instead, which writes the file to disk.',
    params: z.object({
      binary: z.boolean().default(true).describe('true = GLB, false = glTF JSON'),
      selectionOnly: z.boolean().default(false),
      animations: z.boolean().default(true).describe('Write the keyframe animation as glTF animations, one per clip (default). false = the static pose only.'),
      clips: clipsParam,
    }),
    run(ctx, p) {
      return exportFile(ctx, p.binary ? 'glb' : 'gltf', p.selectionOnly, undefined, p.animations, p.clips);
    },
  }),

  defineCommand({
    id: 'import.file',
    title: 'Importieren',
    description: `Import a 3D file into the active document: its meshes become new objects (with materials, textures and groups where the format has them), added as ONE undo step and selected. Usually you want the file_import or scene_place_model tool instead, which read the file from disk. Pass the file as base64 (any format) or as text (tessel, gltf, obj, and the ASCII variants of stl, ply and fbx), at most ${MAX_IMPORT_BASE64 / (1024 * 1024)} MB of base64; name is the file name and names objects that have none.

Placement: the imported model is treated as one unit with its own origin (the origin of the file's coordinates). scale (one factor, or [x, y, z] along the model's own axes) and then rotation (Euler XYZ in degrees) are applied about that origin, then the origin is put at position (world space, meters). Each object's transform is composed with this exactly, so the parts keep their arrangement; the default places the model as it is in the file. groupName wraps everything that was imported, the file's own group hierarchy included, in ONE new group of that name (returned as groupId), so the model can be selected as a whole with group.select; groupId (a group id or name, null = top level) is the existing group that gets the new group, or without groupName the imported top-level objects and groups.

Materials: with reuseMaterials (default true) an imported material is not added when the document already has the same one, i.e. same name (a ".001" style suffix is ignored), same colours and values, and byte-identical texture images in the same slots; the existing material is assigned instead. Identical textures (same image file bytes, same size) are reused the same way. So importing ten machines that share "Steel" leaves one "Steel". A material that differs in any value is added under a unique name. reuseMaterials false always adds copies. OBJ files name their materials without values (the .mtl is a separate file), so an OBJ material reuses an existing material of the same name.

Formats: glb / gltf (hierarchy, PBR materials, embedded textures; a .gltf must be self-contained; names are kept exactly; files written by Tessel come back with their polygons (quads, n-gons), corner UVs and marked seams and sharp edges, other glTF files as triangles), obj (polygons and UVs kept; materials by name only), stl and ply (one object, no materials), fbx (meshes, hierarchy, basic materials, embedded textures; converted to Y up and meters), tessel (a Tessel project file: ALL its objects with their modifiers, visibility, metadata, animation keys (frames converted to this document\'s fps, keeping the time in seconds), instance sets, asset links and definitions (one the document already has, by file or content, is reused), groups, materials and textures are merged into this document under new ids; boolean modifiers keep pointing at the merged copies of their targets; only the keys of the active clip are merged, not the bone keys, the other clips, the root object, the camera animation or the named areas, which warnings says). Triangle formats come in as triangle meshes with vertices at the same position welded. Parent nodes become groups; world transforms are kept as object transforms where possible and baked into the vertices otherwise (shear, mirroring; this also happens for a non-uniform or negative placement scale on rotated objects). In glb and gltf files that Tessel wrote with parents or empties, or that have skins or animations, nodes become objects with parents instead, and nodes without a mesh empties (hierarchy chooses); glTF skins come in as armatures with their bones, rest pose (from the inverse bind matrices), static pose and the weights of the bound meshes (at most 4 per vertex; a common scale of the inverse bind matrices goes to the armature object), unless hierarchy is groups. Animations, cameras and lights are not imported.

Returns objects, groups, materials and textures as { id, name } (materials and textures with reused: true when an existing one was used), reused: { materials, textures } (counts), groupId (only with groupName), bounds: { min, max } (world-space box around everything added, after the placement) and warnings about anything that was skipped (e.g. textures in separate files). Names are made unique in the document, so compare the returned names if you rely on them. A tessel file with data this version no longer supports is imported without it: the first droppedContent warnings say what was dropped (the file itself stays unchanged).`,
    params: z.object({
      format: z.enum(importFormats),
      name: z.string().min(1).describe('File name, e.g. "chair.glb".'),
      base64: z.string().optional().describe('The file as base64 (no data: prefix).'),
      text: z.string().optional().describe('The file as text, for text formats.'),
      position: finiteVec3.optional().describe('Where the origin of the imported model is put, in world space (meters). Default [0, 0, 0].'),
      rotation: finiteVec3.optional().describe('Rotation of the whole model about its origin, Euler XYZ in degrees. Default [0, 0, 0].'),
      scale: z
        .union([z.number().finite(), finiteVec3])
        .optional()
        .refine((s) => s === undefined || (typeof s === 'number' ? s !== 0 : s.every((v) => v !== 0)), 'scale must not be 0')
        .describe("Scale of the whole model about its origin: one factor, or [x, y, z] along the model's own axes. Default 1."),
      groupId: z.string().nullable().optional().describe('Existing group (id or name) to put the imported model into. Default: top level.'),
      groupName: z.string().min(1).optional().describe('Wrap everything imported in one new group with this name; its id is returned as groupId.'),
      hierarchy: z
        .enum(importHierarchies)
        .default('auto')
        .describe('glb and gltf: what the nodes become. objects = objects with parents (scene.set_parent), nodes without a mesh as empties; groups = parent nodes as groups; auto = objects if Tessel wrote the file with parents or empties, or if it has skins or animations, else groups. With objects and auto, skins become armatures with bones and weights; with groups they are left out. Cameras and lights are left out. Minecraft documents always use groups.'),
      reuseMaterials: z.boolean().default(true).describe('Use identical existing materials and textures instead of adding copies.'),
    }),
    async run(ctx, p) {
      if ((p.base64 === undefined) === (p.text === undefined)) throw new Error('Pass the file either as base64 or as text');
      const size = (p.base64 ?? p.text ?? '').length;
      if (size === 0) throw new Error('The file is empty');
      if (size > MAX_IMPORT_BASE64) {
        throw new Error(
          `The file is too large to import: ${(size / (1024 * 1024)).toFixed(0)} MB of data, the limit is ${MAX_IMPORT_BASE64 / (1024 * 1024)} MB of base64 (${(MAX_IMPORT_BASE64 * 3) / 4 / (1024 * 1024)} MB on disk).`,
        );
      }
      const fallbackName = stem(p.name) || 'Import';
      let scene: ImportedScene;
      let dropped: DroppedData[] = [];
      if (p.format === 'tessel') {
        const { state: project, dropped: lost } = parseProject(p.text ?? utf8FromBase64(p.base64 ?? ''));
        dropped = lost;
        if (project.order.length === 0) throw new Error('The project contains no objects, so there is nothing to import (for its materials alone use material.import)');
        scene = projectToScene(project);
      } else {
        // Minecraft documents have neither parents nor empties; there the structure can only survive as groups.
        const hierarchy = isMinecraft(docState(ctx)) ? 'groups' : p.hierarchy;
        if (!ctx.services.importer) throw new Error('The importer is not ready yet');
        scene = await ctx.services.importer.import({ format: p.format, name: p.name, base64: p.base64, text: p.text, hierarchy });
      }
      // Built against the state as it is now, after the (asynchronous) parsing.
      const current = docState(ctx);
      const { state, result } = addImported(current, scene, fallbackName, {
        position: p.position,
        rotation: p.rotation,
        scale: p.scale,
        groupId: p.groupId == null ? null : resolveGroupId(current, p.groupId),
        groupName: p.groupName,
        reuseMaterials: p.reuseMaterials,
      });
      updateDocState(ctx, () => state);
      const { warnings } = reportDropped(ctx.services, dropped, { name: p.name, rewritesFile: false });
      // droppedContent: how many of the warnings are dropped data, which the UI shows as a notice of its own.
      return warnings ? { ...result, warnings: [...warnings, ...result.warnings], droppedContent: warnings.length } : result;
    },
  }),

  defineCommand({
    id: 'material.import',
    title: 'Materialien aus Projekt importieren',
    description: `Copy materials from another Tessel project into the active document, together with the textures they use, as ONE undo step. Usually you want the material_import tool instead, which reads the .tessel file from disk. json is the text of a .tessel project file (at most ${MAX_IMPORT_BASE64 / (1024 * 1024)} MB). names limits the copy to the materials with those names: each entry is an exact material name of that project or a glob with * and ? (case-sensitive); an entry that matches nothing is an error that lists the project's material names. Without names all materials of the project are copied. A material the document already has, i.e. same name (a ".001" style suffix is ignored), same colours and values and byte-identical texture images in the same slots, is not copied: the existing one is returned with reused: true. Identical textures are reused the same way. A new material whose name is taken gets a unique name (".001"), so use the returned names and ids. Nothing is assigned to objects; use material.assign. Returns materials and textures as { id, name, reused } and reused: { materials, textures } (counts).`,
    params: z.object({
      json: z.string().min(1).describe('The content of a .tessel project file.'),
      names: z.array(z.string().min(1)).max(1000).optional().describe('Material names of that project to copy (exact, or globs such as "Steel*"). Default: all.'),
    }),
    run(ctx, p) {
      if (p.json.length > MAX_IMPORT_BASE64) throw new Error(`The project text is too large: the limit is ${MAX_IMPORT_BASE64 / (1024 * 1024)} MB`);
      const project = parseProject(p.json).state;
      const { state, result } = addMaterials(docState(ctx), project, p.names);
      updateDocState(ctx, () => state);
      return result;
    },
  }),
];
