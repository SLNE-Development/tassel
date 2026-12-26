import { DEFAULT_VERSION } from '../../core/minecraft/versions';
import type { Preferences } from '../../core/preferences';

/** The settings a new Minecraft Java document starts with in the dialog; the texture size is the one of the settings. */
export const initialJava = (preferences: Pick<Preferences, 'newModelTextureWidth' | 'newModelTextureHeight'>) => ({
  fileName: '',
  parent: '',
  ambientOcclusion: true,
  textureSize: [preferences.newModelTextureWidth, preferences.newModelTextureHeight] as [number, number],
  version: DEFAULT_VERSION,
});
