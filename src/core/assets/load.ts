// Reading asset files (.tessel). Kept apart from model.ts, which project.ts depends on. DOM-free.
import { parseProject } from '../project';
import { assetFromState, type LoadedAsset } from './model';

/** Reads a .tessel file as an asset with the given id. Throws like `parseProject` for a file that is not valid. */
export function loadAssetFile(text: string, base: { id: string; name: string; path: string | null; tags?: readonly string[]; revision?: number }): LoadedAsset {
  return assetFromState(parseProject(text).state, base);
}
