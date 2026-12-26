// Resolving asset references (id, exact name or glob) as commands accept them. DOM-free.
import { globMatcher, isGlob } from '../refs';
import { own } from '../state';
import type { AssetDef, DocState, SceneObject } from '../types';

/** The asset for an id, an exact name or a glob that matches exactly one asset; undefined if none matches. Throws if several match. */
export function findAsset(state: DocState, ref: string): AssetDef | undefined {
  const assets = state.assets ?? {};
  const byId = own(assets, ref);
  if (byId) return byId;
  const all = Object.values(assets);
  let matches = all.filter((a) => a.name === ref);
  if (matches.length === 0 && isGlob(ref)) {
    const match = globMatcher(ref);
    matches = all.filter((a) => match(a.name));
  }
  if (matches.length > 1) throw new Error(`"${ref}" matches ${matches.length} assets (${matches.map((a) => `"${a.name}" (${a.id})`).join(', ')}); use an id or a more specific name`);
  return matches[0];
}

/** Like `findAsset`, but throws a helpful error when nothing matches. */
export function resolveAsset(state: DocState, ref: string): AssetDef {
  const asset = findAsset(state, ref);
  if (asset) return asset;
  const names = Object.values(state.assets ?? {}).map((a) => `"${a.name}"`);
  throw new Error(`Asset "${ref}" does not exist${names.length > 0 ? `; the document has ${names.slice(0, 10).join(', ')}` : ' (define one with asset.define)'}`);
}

/**
 * Throws if the object places an asset. Its mesh is then the asset's shared one and is not saved with the object,
 * so every command that edits or writes a base mesh of an existing object calls this first.
 */
export function assertOwnMesh(state: DocState, obj: SceneObject): void {
  assertNotPlaced(state, obj, 'open the asset to edit it');
}

/**
 * Throws if the object places an asset, saying what the asset decides (`action`: "open the asset to edit it").
 * Instance sets cannot be unlinked, so they are only pointed to asset.open.
 */
export function assertNotPlaced(state: DocState, obj: SceneObject, action: string, reason = ''): void {
  if (!obj.asset) return;
  const asset = JSON.stringify(state.assets?.[obj.asset.id]?.name ?? obj.asset.id);
  const unlink = obj.instances ? '' : ', or make the object independent first (asset.unlink)';
  throw new Error(`"${obj.name}" places the asset ${asset}${reason}: ${action} (asset.open)${unlink}`);
}
