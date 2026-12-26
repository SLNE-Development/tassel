// Reading asset files (.tessel). Kept apart from model.ts, which project.ts depends on. DOM-free.
import { parentedIds } from '../hierarchy';
import { parseProject } from '../project';
import type { DroppedData } from '../removedFeatures';
import { assetFromState, type LoadedAsset } from './model';

/**
 * Reads a .tessel file as an asset with the given id; `dropped` says what of the file is not read any more,
 * `linked` whether its objects have parents (an asset is one mesh, so those links are not part of it).
 * Throws like `parseProject` for a file that is not valid.
 */
export function loadAssetFile(text: string, base: { id: string; name: string; path: string | null; tags?: readonly string[]; revision?: number }): LoadedAsset & { dropped: DroppedData[]; linked: boolean } {
  const { state, dropped } = parseProject(text);
  return { ...assetFromState(state, base), dropped, linked: parentedIds(state.objects).length > 0 };
}
