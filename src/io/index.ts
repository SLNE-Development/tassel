// The file format services: registered in main.tsx, called by the export.file / import.file commands.
import { shownLaterInClips } from '../core/animationShown';
import { pickClips } from '../core/clips';
import { flattenAssets } from '../core/assets/model';
import type { DocState, ExportResult, ExportService, ImportService, ImportedScene } from '../core/types';
import { FileError, fromBase64, toBase64 } from './bytes';
import { animationNotWritten } from './gltfAnimation';
import { readGltf } from './gltfRead';
import { hasLinkedEmpties } from './gltfNodes';
import { writeGlb, writeGltf } from './gltfWrite';
import { browserImageOps, type ImageOps } from './imageOps';
import { fileStem } from './names';
import { parseObj, writeObj } from './obj';
import { collectItems } from './scene';
import { writePly, writeStl } from './stlPly';
import { readFbx, readPly, readStl } from './threeLoaders';
import { writeUsdz } from './usdz';
import { exportJavaModel } from '../core/minecraft/javaExport';

/** `exported` (`source` with its assets resolved, or `source` itself) with the objects `ids` of `source` visible. */
function withShown(exported: DocState, source: DocState, ids: readonly string[]): DocState {
  const visible = (state: DocState): DocState => ({ ...state, objects: { ...state.objects, ...Object.fromEntries(ids.map((id) => [id, { ...state.objects[id], visible: true }])) } });
  return exported === source ? visible(source) : flattenAssets(visible(source));
}

export function createExporter(ops: ImageOps = browserImageOps): ExportService {
  return {
    async export(exported, { format, ids, name = 'model', source = exported, sourceIds = ids, animations = true, clips }) {
      const gltf = format === 'glb' || format === 'gltf';
      const warnings: string[] = [];
      // Hidden objects that a key shows (in any clip that is written) are written visible; the animation hides them (scale 0) until then.
      const shown = gltf && animations ? shownLaterInClips(source, sourceIds, pickClips(source, clips)) : [];
      const state = shown.length > 0 ? withShown(exported, source, shown) : exported;
      const items = collectItems(state, ids);
      // Skins are not written yet: bound meshes are written as they stand in the static pose, without bones and weights.
      if (gltf && items.some((item) => state.objects[item.id]?.skin !== undefined && state.objects[item.id].skin?.enabled !== false)) {
        warnings.push('Skins are not exported yet: meshes bound to an armature are written as they stand in the static pose, without bones and weights, and the animation of their armature is not written.');
      }
      if (!gltf && format !== 'json') {
        const warning = animationNotWritten(source, format);
        if (warning) warnings.push(warning);
      }
      // glTF does not allow empty lists, and an empty file of another format helps nobody. A Java model may have no elements.
      // Only glTF has empties; alone, without a parent or children, they are no reason for a file.
      if (items.length === 0 && format !== 'json' && !(gltf && hasLinkedEmpties(source, sourceIds))) throw new Error('Nothing to export: none of the objects to export is visible and has a face');
      const write = async (): Promise<ExportResult> => {
        switch (format) {
          case 'glb':
            return { base64: toBase64(await writeGlb(state, items, ops, { source, ids: sourceIds, animations, clips, warnings })) };
          case 'gltf':
            return { text: await writeGltf(state, items, ops, { source, ids: sourceIds, animations, clips, warnings }) };
          case 'obj':
            return writeObj(state, items, name);
          case 'stl':
            return { base64: toBase64(writeStl(items)) };
          case 'ply':
            return { base64: toBase64(writePly(items)) };
          case 'usdz':
            return { base64: toBase64(await writeUsdz(state, items)) };
          case 'json':
            return { text: exportJavaModel(state, ids ? { ids } : {}) };
        }
      };
      const result = await write();
      return warnings.length > 0 ? { ...result, warnings } : result;
    },
  };
}

export function createImporter(ops: ImageOps = browserImageOps): ImportService {
  return {
    async import({ format, name, base64, text, hierarchy }) {
      const stem = fileStem(name) || 'Import';
      // Loaders throw all kinds of things on malformed files; callers get one clear sentence.
      const guarded = async (read: () => ImportedScene | Promise<ImportedScene>): Promise<ImportedScene> => {
        try {
          return await read();
        } catch (error) {
          if (error instanceof FileError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`The ${format.toUpperCase()} file could not be read (it may be damaged or not a ${format.toUpperCase()} file): ${message}`);
        }
      };
      if (format === 'obj') return guarded(() => parseObj(text ?? new TextDecoder().decode(fromBase64(base64 ?? '')), stem));
      const bytes = base64 !== undefined ? fromBase64(base64) : new TextEncoder().encode(text ?? '');
      if (bytes.length === 0) throw new FileError('The file is empty');
      switch (format) {
        case 'glb':
        case 'gltf':
          return guarded(() => readGltf(bytes, stem, ops, hierarchy));
        case 'stl':
          return guarded(() => readStl(bytes, stem));
        case 'ply':
          return guarded(() => readPly(bytes, stem));
        case 'fbx':
          return guarded(() => readFbx(bytes, stem));
      }
    },
  };
}
