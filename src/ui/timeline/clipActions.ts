// What the clip bar does, and the UI actions of the clips (menus, palette, shortcuts): every change goes through the
// `clip.*` commands, so it is one undo step and the same as an agent would do. The bar itself is ClipBar.tsx.
import { create } from 'zustand';
import { setTimelineOpen, usePlayback, stopBlendPreview } from '../../app/playback';
import { execute, selectDocState, useApp } from '../../app/store';
import { getT, type Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { notifyError, notifyInfo } from '../toast';
import { DEFAULT_BLEND_SECONDS, clipRows, defaultBlendTarget, loopToggle, neighbourClip, newClipName } from './clipBarLogic';

/** Own state of the bar: which clip is being renamed, what the blend control is set to. Not part of any document. */
export const useClipBar = create<{ renaming: string | null; blendTo: string | null; blendSeconds: number }>(() => ({ renaming: null, blendTo: null, blendSeconds: DEFAULT_BLEND_SECONDS }));

const state = () => selectDocState(useApp.getState());
const rows = () => clipRows(state(), usePlayback.getState().loop);
const run = (id: string, params?: unknown): Promise<unknown> => execute(id, params).catch(notifyError);

export const activateClip = (clip: string) => run('clip.activate', { clip });

/** A new, empty clip after the last one, which becomes the active one. */
export async function addClip(): Promise<void> {
  const created = (await run('clip.create', { name: newClipName(rows(), getT().clips.newName) })) as { id?: string } | undefined;
  if (created?.id) await activateClip(created.id);
}

/** A copy of the active clip (named by the command) right after it, which becomes the active one. */
export async function duplicateClip(): Promise<void> {
  const copy = (await run('clip.duplicate', {})) as { id?: string } | undefined;
  if (copy?.id) await activateClip(copy.id);
}

export async function deleteClip(clip?: string): Promise<void> {
  const target = clip ?? rows().find((r) => r.active)?.id;
  if (!target) return;
  if (rows().length < 2) return void notifyInfo(getT().clips.lastClip, getT().clips.lastClipHint);
  await run('clip.delete', { clip: target });
}

export async function renameClip(clip: string, name: string): Promise<void> {
  const next = name.trim();
  if (next && rows().find((r) => r.id === clip)?.name !== next) await run('clip.rename', { clip, name: next });
}

/** Opens the timeline and puts the name of the active clip into edit. */
export function startRename(): void {
  setTimelineOpen(true);
  useClipBar.setState({ renaming: rows().find((r) => r.active)?.id ?? null });
}

export function switchClip(delta: number): Promise<unknown> | void {
  const next = neighbourClip(rows(), delta);
  if (next) return activateClip(next.id);
}

/** The loop button: the loop flag of the active clip if it has clip data, else the timeline's own flag (as before clips). */
export function toggleLoop(): Promise<unknown> | void {
  const { to, store } = loopToggle(state(), usePlayback.getState().loop);
  if (store === 'timeline') return void usePlayback.setState({ loop: to });
  return run('clip.update', { loop: to });
}

export function toggleRootMotion(): Promise<unknown> {
  const now = state().animation?.clip?.rootMotion ?? 'keep';
  return run('clip.update', { rootMotion: now === 'remove' ? 'keep' : 'remove' });
}

/** The active object becomes the root object, or none if it is the root already. */
export function toggleRootObject(): Promise<unknown> | void {
  const { activeId, rootObject } = state();
  if (!activeId) return void notifyInfo(getT().toasts.noActiveObject, getT().toasts.noActiveObjectHint);
  return run('scene.set_root', { objectId: rootObject === activeId ? null : activeId });
}

/** Blend preview from the active clip to `to` (default: the one chosen in the bar, else the next one). */
export function previewBlend(to?: string): Promise<unknown> | void {
  const all = rows();
  const active = all.find((r) => r.active);
  const chosen = to ?? useClipBar.getState().blendTo;
  const target = all.find((r) => r.id === chosen && !r.active) ?? defaultBlendTarget(all);
  if (!active || !target) return void notifyInfo(getT().clips.needTwoClips, getT().clips.needTwoClipsHint);
  return run('clip.preview_blend', { from: active.id, to: target.id, duration: useClipBar.getState().blendSeconds });
}

export const stopPreview = (): void => stopBlendPreview();

type Text = (t: Dictionary) => string;
type Define = (action: Omit<Action, 'title' | 'group'> & { title: Text; group: 'animation' }) => Action;

/** The clip actions; no default shortcuts, so that they can be bound in the keymap. */
export const clipActions = (action: Define): Action[] => [
  action({ id: 'clip.new', title: (t) => t.clips.actions.new, group: 'animation', command: 'clip.create', run: addClip }),
  action({ id: 'clip.duplicate', title: (t) => t.clips.actions.duplicate, group: 'animation', command: 'clip.duplicate', run: duplicateClip }),
  action({ id: 'clip.rename', title: (t) => t.clips.actions.rename, group: 'animation', command: 'clip.rename', run: startRename }),
  action({ id: 'clip.delete', title: (t) => t.clips.actions.delete, group: 'animation', command: 'clip.delete', run: () => deleteClip() }),
  action({ id: 'clip.next', title: (t) => t.clips.actions.next, group: 'animation', command: 'clip.activate', run: () => switchClip(1) }),
  action({ id: 'clip.previous', title: (t) => t.clips.actions.previous, group: 'animation', command: 'clip.activate', run: () => switchClip(-1) }),
  action({ id: 'clip.toggle_loop', title: (t) => t.clips.actions.toggleLoop, group: 'animation', formats: ['free'], run: toggleLoop }),
  action({ id: 'clip.toggle_root_motion', title: (t) => t.clips.actions.toggleRootMotion, group: 'animation', command: 'clip.update', run: toggleRootMotion }),
  action({ id: 'clip.set_root', title: (t) => t.clips.actions.setRoot, group: 'animation', command: 'scene.set_root', run: toggleRootObject }),
  action({ id: 'clip.blend_preview', title: (t) => t.clips.actions.blendPreview, group: 'animation', when: 'object', command: 'clip.preview_blend', run: () => previewBlend() }),
  action({ id: 'clip.stop_preview', title: (t) => t.clips.actions.stopPreview, group: 'animation', command: 'clip.stop_preview', run: stopPreview }),
];
