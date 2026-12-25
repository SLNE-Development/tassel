// State and actions of the animation tools (presets, visibility intervals): what the animation
// panel, the timeline and the viewport (preset drops) share.
import { create } from 'zustand';
import { frameOf } from '../../app/playback';
import { execute, selectDocState, useApp } from '../../app/store';
import { presetNames, type PresetName } from '../../core/animPresets';
import type { DocState } from '../../core/types';
import { getT } from '../../i18n';
import { notifyError, notifyInfo } from '../toast';

export type AnimToolsTab = 'presets' | 'dope' | 'checks';

/** Panel id of the animation tools in the dock. */
export const ANIM_TOOLS_PANEL = 'animation-tools';

export const useAnimTools = create<{ tab: AnimToolsTab; duration: number; dopeSelectionOnly: boolean }>(() => ({
  tab: 'presets',
  duration: 1,
  dopeSelectionOnly: false,
}));

const docState = (): DocState => selectDocState(useApp.getState());
const playhead = () => frameOf(useApp.getState().activeDocId);

// ---------------------------------------------------------------------------------------------------------
// Presets: click or drag & drop

/** Data type of a preset being dragged (onto the viewport or the timeline). */
export const PRESET_MIME = 'application/x-tessel-anim-preset';

export const isPresetDrag = (event: { dataTransfer: DataTransfer | null }): boolean => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes(PRESET_MIME);

/** The preset a drop carries, or null. */
export function droppedPreset(event: { dataTransfer: DataTransfer | null }): PresetName | null {
  const value = event.dataTransfer?.getData(PRESET_MIME) ?? '';
  return (presetNames as readonly string[]).includes(value) ? (value as PresetName) : null;
}

/** Applies a preset to objects (default: the selection) starting at a frame (default: the playhead). */
export function applyPresetTo(preset: PresetName, ids?: readonly string[], frame?: number): unknown {
  const targets = ids ?? docState().selection;
  if (targets.length === 0) return notifyInfo(getT().animTools.nothingSelected, getT().animTools.nothingSelectedHint);
  const duration = useAnimTools.getState().duration;
  return execute('anim.preset', { ids: [...targets], preset, fromFrame: Math.max(0, Math.round(frame ?? playhead())), duration }).catch(notifyError);
}

// ---------------------------------------------------------------------------------------------------------
// Visibility from the playhead on

export function visibilityFromHere(visible: boolean): unknown {
  const state = docState();
  if (state.selection.length === 0) return notifyInfo(getT().animTools.nothingSelected, getT().animTools.nothingSelectedHint);
  return execute(visible ? 'anim.show' : 'anim.hide', { ids: [...state.selection], fromFrame: playhead() }).catch(notifyError);
}
