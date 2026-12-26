// The playhead: which frame of its animation each open document shows, and playback. UI state, not part
// of any document (and so not undoable): the viewport displays `animatedState(doc.state, frame)`, the
// timeline moves the frame, and frame-aware commands take their frame as a parameter instead.
import { create } from 'zustand';
import { DEFAULT_FPS, DEFAULT_FRAME_COUNT, animatedState } from '../core/animation';
import { blendStates, blendWeight, loopFrame } from '../core/clipBlend';
import { clipLoops } from '../core/clips';
import { clampFrame, playbackFrame } from '../core/playhead';
import { showsStaticPose } from '../core/rig/rigMode';
import type { Animation, DocState } from '../core/types';
import { services, useApp } from './store';

export interface PlaybackState {
  /** Current frame per document id (a whole number); a document without an entry is on frame 0. */
  frames: Readonly<Record<string, number>>;
  /** Id of the document that is playing, or null. */
  playing: string | null;
  loop: boolean;
  /** "Kamera-Ansicht": the viewport looks through the animated camera (if the document has camera keys). */
  cameraView: boolean;
  /** Whether the timeline dock is shown. */
  timelineOpen: boolean;
  /** The running blend preview (`clip.preview_blend`), or null. UI state: nothing of it is stored or undoable. */
  blend: BlendPreview | null;
}

/** A cross-fade of two clips of one document, shown in its viewport. */
export interface BlendPreview {
  docId: string;
  from: Animation;
  to: Animation;
  duration: number;
  /** Seconds since it started. */
  elapsed: number;
}

const OPEN_KEY = 'tessel.timeline.open';

function storedOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

export const usePlayback = create<PlaybackState>(() => ({ frames: {}, playing: null, loop: true, cameraView: false, timelineOpen: storedOpen(), blend: null }));

/** Whether the visible document's playback loops: the `loop` of its active clip if it has one, else the timeline's loop button. */
export function isLooping(docId: string, playback: PlaybackState = usePlayback.getState()): boolean {
  return clipLoops(useApp.getState().docs[docId]?.state.animation, playback.loop);
}

export function setTimelineOpen(open: boolean): void {
  // The preview is controlled from the clip bar: it ends with it.
  if (!open) stopBlendPreview();
  usePlayback.setState({ timelineOpen: open });
  try {
    globalThis.localStorage?.setItem(OPEN_KEY, open ? '1' : '0');
  } catch {
    // Not remembered across sessions then.
  }
}

/** fps and length of a document's animation (the defaults while it has none). */
export function animationRange(docId: string): { fps: number; frameCount: number } {
  const animation = useApp.getState().docs[docId]?.state.animation;
  return { fps: animation?.fps ?? DEFAULT_FPS, frameCount: animation?.frameCount ?? DEFAULT_FRAME_COUNT };
}

/** The frame a document shows, inside its animation's range. */
export function frameOf(docId: string, playback: PlaybackState = usePlayback.getState()): number {
  const frame = playback.frames[docId];
  return frame === undefined ? 0 : clampFrame(frame, animationRange(docId).frameCount);
}

let request = 0;
/** Where and when the running playback started. */
let origin = { frame: 0, time: 0 };

function tick(now: number): void {
  request = 0;
  const { playing, frames } = usePlayback.getState();
  const doc = playing === null ? undefined : useApp.getState().docs[playing];
  // Playback belongs to the document on screen; in edit mode the static pose is shown.
  if (playing === null || !doc || useApp.getState().activeDocId !== playing || showsStaticPose(doc.state)) return pause();
  const { fps, frameCount } = animationRange(playing);
  const { frame, ended } = playbackFrame(origin.frame, (now - origin.time) / 1000, fps, frameCount, isLooping(playing));
  if (frame !== frames[playing]) usePlayback.setState({ frames: { ...frames, [playing]: frame } });
  if (ended) return pause();
  request = requestAnimationFrame(tick);
}

export function pause(): void {
  if (request) cancelAnimationFrame(request);
  request = 0;
  if (usePlayback.getState().playing !== null) usePlayback.setState({ playing: null });
}

/** Plays the visible document from its current frame (from the start if it is on the last frame). */
export function play(): void {
  pause();
  stopBlendPreview();
  const app = useApp.getState();
  const docId = app.activeDocId;
  if (app.docs[docId] && showsStaticPose(app.docs[docId].state)) return;
  const { frameCount } = animationRange(docId);
  let frame = frameOf(docId);
  if (frame >= frameCount - 1) frame = 0;
  origin = { frame, time: performance.now() };
  usePlayback.setState((s) => ({ playing: docId, frames: { ...s.frames, [docId]: frame } }));
  request = requestAnimationFrame(tick);
}

export function togglePlay(): void {
  if (usePlayback.getState().playing !== null) pause();
  else play();
}

/** Moves the playhead of a document (default: the visible one); playback goes on from there. */
export function setFrame(frame: number, docId: string = useApp.getState().activeDocId): void {
  const next = clampFrame(frame, animationRange(docId).frameCount);
  if (usePlayback.getState().blend?.docId === docId) stopBlendPreview();
  const state = usePlayback.getState();
  if (state.playing === docId) origin = { frame: next, time: performance.now() };
  if (state.frames[docId] === next) return;
  usePlayback.setState({ frames: { ...state.frames, [docId]: next } });
}

// ---------------------------------------------------------------------------------------------------------
// Blend preview (clip.preview_blend): two clips cross-fade in the viewport. Not stored, not exported, no undo step.

let blendRequest = 0;
let blendStart = 0;
/** The evaluation bases of the running preview: the displayed state with each clip as its animation. */
let blendBases: { state: DocState; from: DocState; to: DocState } | null = null;
/** What the preview was started on; when it changes, the preview ends. */
let blendScene: Pick<DocState, 'objects' | 'animation' | 'clips'> | null = null;

const pickScene = (state: DocState | undefined) => (state ? { objects: state.objects, animation: state.animation, clips: state.clips } : null);

function blendTick(now: number): void {
  blendRequest = 0;
  const { blend } = usePlayback.getState();
  if (!blend) return;
  usePlayback.setState({ blend: { ...blend, elapsed: (now - blendStart) / 1000 } });
  blendRequest = requestAnimationFrame(blendTick);
}

/** Cross-fades `from` into `to` in the viewport of the visible document, then plays `to` on until it is stopped. */
export function startBlendPreview(from: Animation, to: Animation, duration: number): void {
  pause();
  const docId = useApp.getState().activeDocId;
  // Like playback, the preview shows the animated pose, not the static one of edit mode.
  const shown = useApp.getState().docs[docId]?.state;
  if (shown && showsStaticPose(shown)) return stopBlendPreview();
  if (blendRequest) cancelAnimationFrame(blendRequest);
  blendBases = null;
  blendShown = null;
  blendScene = pickScene(useApp.getState().docs[docId]?.state);
  blendStart = performance.now();
  usePlayback.setState({ blend: { docId, from, to, duration, elapsed: 0 } });
  blendRequest = requestAnimationFrame(blendTick);
}

export function stopBlendPreview(): void {
  if (blendRequest) cancelAnimationFrame(blendRequest);
  blendRequest = 0;
  blendBases = null;
  blendShown = null;
  if (usePlayback.getState().blend) usePlayback.setState({ blend: null });
}

/** The last state shown, so that asking again in the same frame gives the same object. */
let blendShown: { state: DocState; elapsed: number; result: DocState } | null = null;

/** The document as the running blend preview shows it, or null when there is none for this document (or it is in edit mode). */
export function blendPreviewState(docId: string, state: DocState): DocState | null {
  const blend = usePlayback.getState().blend;
  if (!blend || blend.docId !== docId || showsStaticPose(state)) return null;
  if (blendShown?.state === state && blendShown.elapsed === blend.elapsed) return blendShown.result;
  if (blendBases?.state !== state) blendBases = { state, from: { ...state, animation: blend.from }, to: { ...state, animation: blend.to } };
  // A clip that does not loop holds its last frame, as an engine plays it.
  const at = (clip: Animation) => loopFrame(blend.elapsed, clip.fps, clip.frameCount, clipLoops(clip, usePlayback.getState().loop));
  const from = animatedState(blendBases.from, at(blend.from));
  const to = animatedState(blendBases.to, at(blend.to));
  const result = blendStates(from, to, blendWeight(blend.elapsed, blend.duration), state.objects);
  blendShown = { state, elapsed: blend.elapsed, result };
  return result;
}

services.clipPreview = { start: startBlendPreview, stop: stopBlendPreview };

// The preview ends with any change of the scene or the clips, when its document leaves the screen or enters edit mode.
useApp.subscribe((app) => {
  const blend = usePlayback.getState().blend;
  if (!blend) return;
  const state = app.docs[blend.docId]?.state;
  const at = blendScene;
  if (app.activeDocId !== blend.docId || !state || showsStaticPose(state) || !at || state.objects !== at.objects || state.animation !== at.animation || state.clips !== at.clips) stopBlendPreview();
});

// Playback stops when its document leaves the screen, enters edit mode or is closed; closed documents are forgotten.
useApp.subscribe((app) => {
  const { playing, frames } = usePlayback.getState();
  if (playing !== null && (app.activeDocId !== playing || !app.docs[playing] || showsStaticPose(app.docs[playing].state))) pause();
  const gone = Object.keys(frames).filter((id) => !app.docs[id]);
  if (gone.length > 0) {
    const kept = { ...frames };
    for (const id of gone) delete kept[id];
    usePlayback.setState({ frames: kept });
  }
});
