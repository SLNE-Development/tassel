import type { Preferences } from '../core/preferences';
import { defaultRenderSettings, presetSun, type RenderSettingsPatch } from '../core/render';

// The render settings a NEW document made in the editor starts with (settings: rendering). Only what differs from the
// defaults is passed to `document.new`, so a document made with the factory settings is the one the command always made.

type Start = Pick<RenderSettingsPatch, 'environment' | 'sun' | 'output'>;

/** The render settings a new document starts with, or `undefined` while they are the default ones. */
export function newDocumentRender(preferences: Preferences): Start | undefined {
  const base = defaultRenderSettings;
  const output: NonNullable<Start['output']> = {};
  if (preferences.renderWidth !== base.output.width) output.width = preferences.renderWidth;
  if (preferences.renderHeight !== base.output.height) output.height = preferences.renderHeight;
  if (preferences.renderSamples !== base.output.samples) output.samples = preferences.renderSamples;
  if (preferences.renderFormat !== base.output.format) output.format = preferences.renderFormat;
  const start: Start = {};
  if (Object.keys(output).length > 0) start.output = output;
  // The sun goes with the preset, as in the render settings.
  if (preferences.renderEnvironment !== base.environment.preset) {
    start.environment = { preset: preferences.renderEnvironment };
    start.sun = presetSun[preferences.renderEnvironment];
  }
  return Object.keys(start).length > 0 ? start : undefined;
}
