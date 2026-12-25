// Reading asset files (.tessel). Kept apart from model.ts, which project.ts depends on. DOM-free.
import { parseProject } from '../project';
import type { DroppedData } from '../removedFeatures';
import { assetFromState, type LoadedAsset } from './model';

/**
 * Reads a .tessel file as an asset with the given id; `dropped` says what of the file is not read any more.
 * Throws like `parseProject` for a file that is not valid.
 */
export function loadAssetFile(text: string, base: { id: string; name: string; path: string | null; tags?: readonly string[]; revision?: number }): LoadedAsset & { dropped: DroppedData[] } {
  const { state, dropped } = parseProject(text);
  return { ...assetFromState(state, base), dropped };
}
