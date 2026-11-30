// State and actions of the animation tools (presets, shot list, visibility intervals): what the animation
// panel, the timeline and the viewport (preset drops) share.
import { create } from 'zustand';
import { frameOf } from '../../app/playback';
import { execute, selectDocState, services, useApp } from '../../app/store';
import { DEFAULT_CAMERA_FOV, animatedState } from '../../core/animation';
import { presetNames, type PresetName } from '../../core/animPresets';
import type { CameraShot, DocState } from '../../core/types';
import { getT } from '../../i18n';
import { notifyError, notifyInfo } from '../toast';

export type AnimToolsTab = 'presets' | 'shots' | 'dope' | 'checks';

/** Panel id of the animation tools in the dock. */
export const ANIM_TOOLS_PANEL = 'animation-tools';

export const useAnimTools = create<{ tab: AnimToolsTab; duration: number; dopeSelectionOnly: boolean; thumbs: number }>(() => ({
  tab: 'presets',
  duration: 1,
  dopeSelectionOnly: false,
  /** Bumped to make the shot thumbnails again. */
  thumbs: 0,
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

// ---------------------------------------------------------------------------------------------------------
// Shots

/** The shot list as camera.shots_set takes it (frames). */
export const shotParams = (shots: readonly CameraShot[]) =>
  shots.map((s) => ({ name: s.name, fromFrame: s.from, toFrame: s.to, position: s.position, target: s.target, fov: s.fov, move: s.move, ease: s.ease, ...(s.amount !== undefined ? { amount: s.amount } : {}) }));

export function setShots(shots: readonly CameraShot[]): Promise<unknown> {
  return execute('camera.shots_set', { shots: shotParams(shots) }).catch(notifyError);
}

/** Adds a shot that starts at the playhead with the camera the viewport looks through now (2 s, or up to the next shot). */
export function addShotFromView(): unknown {
  const state = docState();
  const camera = services.viewport?.getCamera();
  if (!camera) return;
  const fps = state.animation?.fps ?? 24;
  const from = playhead();
  const shots = [...(state.animation?.shots ?? [])];
  const inside = shots.findIndex((s) => from >= s.from && from < s.to);
  if (inside >= 0) {
    // Inside a shot: the new one starts here and the old one ends here (a shot cannot start where one starts).
    if (shots[inside].from === from) return notifyInfo(getT().animTools.shots.add);
    shots[inside] = { ...shots[inside], to: from };
  }
  const next = shots.filter((s) => s.from > from).sort((a, b) => a.from - b.from)[0];
  const to = next ? next.from : from + Math.max(1, Math.round(fps * 2));
  const fov = useApp.getState().preferences.fieldOfView ?? DEFAULT_CAMERA_FOV;
  shots.push({ name: getT().animTools.shots.defaultName(shots.length + 1), from, to, position: camera.position, target: camera.target, fov, move: 'static', ease: 'smooth' });
  return setShots(shots.sort((a, b) => a.from - b.from));
}

// Thumbnails per document and shot (as JSON, together with the document state they were made from).
const thumbs = new Map<string, { state: DocState; url: string }>();
// Screenshots are taken one after the other.
let queue: Promise<unknown> = Promise.resolve();

/** A preview picture of a shot's first frame through its camera, or null when the viewport cannot make one. A new `version` makes it again. */
export function shotThumbnail(docId: string, state: DocState, shot: CameraShot, version = 0): Promise<string | null> {
  const key = `${docId}\u0000${version}\u0000${JSON.stringify(shot)}`;
  const cached = thumbs.get(key);
  if (cached && cached.state.objects === state.objects && cached.state.animation?.tracks === state.animation?.tracks) return Promise.resolve(cached.url);
  const take = async (): Promise<string | null> => {
    const viewport = services.viewport;
    if (!viewport) return null;
    try {
      const result = await viewport.screenshot(
        { width: 192, height: 108, view: 'current', fit: false, camera: { position: shot.position, target: shot.target, fov: shot.fov }, offscreen: true },
        { id: docId, state: animatedState(state, shot.from) },
      );
      const url = `data:image/png;base64,${result.base64}`;
      thumbs.set(key, { state, url });
      return url;
    } catch (error) {
      if (import.meta.env.DEV) console.warn('shot thumbnail failed', error);
      return null;
    }
  };
  const next = queue.then(take, take);
  queue = next;
  return next;
}
