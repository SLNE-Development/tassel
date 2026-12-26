// Named animation clips: several timelines in one document, one of them active. The data and its rules are in
// core/clips.ts; `DocState.animation` is the active clip, so every anim.* command works on it.
import { z } from 'zod';
import { MAX_FPS, MAX_FRAME_COUNT, MAX_KEY_FRAME, animationChannels, countKeys, defaultAnimation } from '../animation';
import { DEFAULT_CLIP_NAME, IMPLICIT_CLIP_ID, clipName, findClip, orderedClips } from '../clips';
import { FREE_ONLY } from '../formats';
import { resolveObjectId } from '../refs';
import { newId, uniqueName } from '../state';
import type { Animation, ClipInfo, DocState, Key, ObjectTrack } from '../types';
import { defineCommand, docState, updateDocState, type AnyCommand } from './registry';

const refParam = (what: string) => z.string().min(1).describe(`The clip: its id or its name (clip.list), e.g. "Walk". ${what}`);

/** Every clip of the document with clip data, in order; the active one is `active`. A document without clips has the one called "Animation". */
interface ClipList {
  readonly clips: readonly Animation[];
  readonly active: Animation;
}

function read(state: DocState): ClipList {
  const current = state.animation ?? defaultAnimation();
  const active: Animation = current.clip ? current : { ...current, clip: { id: IMPLICIT_CLIP_ID, name: DEFAULT_CLIP_NAME } };
  const ordered = orderedClips({ animation: current, clips: state.clips });
  const clips = ordered.length === 0 ? [active] : ordered.map((clip) => (clip === current ? active : clip));
  return { clips, active };
}

/** The state with these clips (in this order) and this one active; `clips` is absent for a single clip. */
function write(state: DocState, clips: readonly Animation[], active: Animation): DocState {
  const { clips: _old, ...rest } = state;
  const activeId = active.clip!.id;
  const others = Object.fromEntries(clips.filter((c) => c.clip!.id !== activeId).map((c) => [c.clip!.id, c]));
  if (clips.length === 1) return { ...rest, animation: active };
  return { ...rest, animation: active, clips: { order: clips.map((c) => c.clip!.id), others } };
}

function omitRoot(state: DocState): DocState {
  const { rootObject: _root, ...rest } = state;
  return rest;
}

const idOf = (clip: Animation) => clip.clip!.id;
const nameOf = (clip: Animation) => clip.clip!.name;

function checkName(clips: readonly Animation[], name: string, except?: Animation): string {
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('The clip name must not be empty');
  if (clips.some((c) => c !== except && clipName(c).toLowerCase() === trimmed.toLowerCase())) throw new Error(`A clip called "${trimmed}" exists already`);
  return trimmed;
}

const withInfo = (clip: Animation, info: Partial<ClipInfo>): Animation => ({ ...clip, clip: { ...clip.clip!, ...info } });

/** The result every clip command ends with: which clips there are, in order, and which one is active. */
function listing(clips: readonly Animation[], active: Animation) {
  return { clips: clips.map(nameOf), active: nameOf(active) };
}

function sliceKeys<K extends { readonly frame: number }>(keys: readonly K[] | undefined, from: number, to: number): K[] {
  return (keys ?? []).filter((k) => k.frame >= from && k.frame <= to).map((k) => ({ ...k, frame: k.frame - from }));
}

/** The keys of one track on the frames `from`..`to`, starting at frame 0; null if there are none. */
function cutTrack(track: ObjectTrack, from: number, to: number): ObjectTrack | null {
  const draft: Record<string, unknown> = {};
  const hold: Record<string, boolean> = {};
  for (const channel of animationChannels) {
    const keys = sliceKeys<Key<unknown>>(track[channel], from, to);
    if (keys.length === 0) continue;
    draft[channel] = keys;
    if (track.holdBefore?.[channel] !== undefined) hold[channel] = track.holdBefore[channel]!;
  }
  return Object.keys(draft).length > 0 ? ({ ...draft, ...(Object.keys(hold).length > 0 ? { holdBefore: hold } : {}) } as ObjectTrack) : null;
}

/** The keys of frames `from`..`to` (both included) of a clip as a clip of their own, starting at frame 0: object tracks, bone tracks and the camera. */
function cutOut(source: Animation, from: number, to: number): Pick<Animation, 'tracks' | 'camera' | 'bones'> {
  const tracks: Record<string, ObjectTrack> = {};
  for (const [id, track] of Object.entries(source.tracks)) {
    const cut = cutTrack(track, from, to);
    if (cut) tracks[id] = cut;
  }
  const bones: Record<string, Record<string, ObjectTrack>> = {};
  for (const [armatureId, mine] of Object.entries(source.bones ?? {})) {
    for (const [boneId, track] of Object.entries(mine)) {
      const cut = cutTrack(track, from, to);
      if (cut) (bones[armatureId] ??= {})[boneId] = cut;
    }
  }
  return { tracks, camera: sliceKeys(source.camera, from, to), ...(Object.keys(bones).length > 0 ? { bones } : {}) };
}

export const clipCommands: AnyCommand[] = [
  defineCommand({
    id: 'clip.list',
    title: 'Clips auflisten',
    description:
      'List the animation clips of the document in their order. A document has one clip until you create more; it is called "Animation". ' +
      'Returns `active` (the name of the clip that the timeline and all anim.* commands work on) and `clips`: per clip `{ id, name, active, fps, frameCount, duration (seconds), keyCount, loop, rootMotion }`. The single clip of a document that has never had clips has the fixed id "animation", which stays valid when more clips are created. Changes nothing.',
    params: z.object({}),
    history: false,
    run(ctx) {
      const { clips, active } = read(docState(ctx));
      return {
        active: nameOf(active),
        clips: clips.map((c) => ({
          id: idOf(c),
          name: nameOf(c),
          active: c === active,
          fps: c.fps,
          frameCount: c.frameCount,
          duration: c.frameCount / c.fps,
          keyCount: countKeys(c),
          // null = no setting: the clip follows the loop button of the timeline. Writing back what was read changes nothing.
          loop: c.clip!.loop ?? null,
          rootMotion: c.clip!.rootMotion ?? 'keep',
        })),
      };
    },
  }),

  defineCommand({
    id: 'clip.create',
    title: 'Clip erstellen',
    description:
      'Create a new animation clip after the last one. It does NOT become active: switch with clip.activate, then the anim.* commands edit it. ' +
      '`name` (unique, any case): the name the clip has in the editor and in a glTF export (one glTF animation per clip). `fps` = frames per second (1..120) and `frameCount` = length in frames (1..100000, duration in seconds = frameCount / fps); ' +
      'both default to those of the active clip. Without `fromFrames` the new clip is empty. ' +
      '`fromFrames: [from, to]` (frames, both included, e.g. [24, 47] = the second second at 24 fps) COPIES the keys of the objects, the bones and the camera on those frames out of the ACTIVE clip into the new one and shifts them so that `from` becomes frame 0; ' +
      'the active clip is not changed (copying cannot lose keys; delete them with anim.delete_key / anim.clear if you meant to move them). frameCount then defaults to `to - from + 1` (a longer range than 100000 frames is refused unless you give a frameCount). ' +
      'A value that holds from an earlier key (no key on `from`) is not carried over: key the start pose on frame `from` first (anim.set_key). ' +
      'Returns `id`, `name`, `fps`, `frameCount`, `keyCount`, `clips` (names in order) and `active`. One undo step.',
    params: z.object({
      name: z.string().min(1).describe('Name of the new clip, e.g. "Walk".'),
      fps: z.number().min(1).max(MAX_FPS).optional().describe('Frames per second. Default: that of the active clip.'),
      frameCount: z.number().int().min(1).max(MAX_FRAME_COUNT).optional().describe('Length in frames, the last frame is frameCount - 1. Default: that of the active clip, or to - from + 1 with fromFrames.'),
      fromFrames: z
        .tuple([z.number().int().min(0).max(MAX_KEY_FRAME), z.number().int().min(0).max(MAX_KEY_FRAME)])
        .optional()
        .describe('[from, to]: copy the keys of these frames (both included) of the active clip into the new clip, starting at its frame 0. Example: [24, 47].'),
      activate: z.boolean().optional().describe('true = the new clip becomes the active one in the same undo step. Default false.'),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { clips, active } = read(docState(ctx));
      const name = checkName(clips, p.name);
      let cut: Pick<Animation, 'tracks' | 'camera' | 'bones'> = { tracks: {}, camera: [] };
      let length = p.frameCount ?? active.frameCount;
      if (p.fromFrames) {
        const [from, to] = p.fromFrames;
        if (to < from) throw new Error(`fromFrames: "to" (${to}) must not be smaller than "from" (${from})`);
        cut = cutOut(active, from, to);
        length = p.frameCount ?? to - from + 1;
        if (length > MAX_FRAME_COUNT) throw new Error(`fromFrames [${from}, ${to}] is ${to - from + 1} frames long, more than the ${MAX_FRAME_COUNT} a clip may have; give a smaller range or a frameCount`);
      }
      const made: Animation = { fps: p.fps ?? active.fps, frameCount: length, ...cut, clip: { id: newId(), name } };
      const now = p.activate ? made : active;
      updateDocState(ctx, (s) => write(s, [...clips, made], now));
      return { id: idOf(made), name, fps: made.fps, frameCount: made.frameCount, keyCount: countKeys(made), ...listing([...clips, made], now) };
    },
  }),

  defineCommand({
    id: 'clip.duplicate',
    title: 'Clip duplizieren',
    description:
      'Copy a clip with all its keys and settings; the copy is placed right after the original and does NOT become active. ' +
      '`name` default: the original name with a number appended (Walk -> Walk.001). Example: { clip: "Walk", name: "Walk fast" }, then change its fps with clip.activate + anim.set_range. ' +
      'Returns `id`, `name`, `clips` (names in order) and `active`. One undo step.',
    params: z.object({
      clip: refParam('Default: the active clip.').optional(),
      name: z.string().min(1).optional().describe('Name of the copy.'),
      activate: z.boolean().optional().describe('true = the copy becomes the active one in the same undo step. Default false.'),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { clips, active } = read(docState(ctx));
      const source = p.clip === undefined ? active : findClip(clips, p.clip);
      const name = p.name !== undefined ? checkName(clips, p.name) : uniqueName(clips.map(nameOf), nameOf(source));
      const copy: Animation = { ...source, clip: { ...source.clip!, id: newId(), name } };
      const list = [...clips.slice(0, clips.indexOf(source) + 1), copy, ...clips.slice(clips.indexOf(source) + 1)];
      const now = p.activate ? copy : active;
      updateDocState(ctx, (s) => write(s, list, now));
      return { id: idOf(copy), name, ...listing(list, now) };
    },
  }),

  defineCommand({
    id: 'clip.rename',
    title: 'Clip umbenennen',
    description:
      'Rename a clip; the name must be unique (any case). The name is the name of the glTF animation in an export. Example: { clip: "Animation", name: "Idle" }. ' +
      'Returns `id`, `name`, `clips` (names in order) and `active`. One undo step.',
    params: z.object({
      clip: refParam('Default: the active clip.').optional(),
      name: z.string().min(1).describe('The new name.'),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { clips, active } = read(docState(ctx));
      const target = p.clip === undefined ? active : findClip(clips, p.clip);
      const name = checkName(clips, p.name, target);
      const renamed = withInfo(target, { name });
      const list = clips.map((c) => (c === target ? renamed : c));
      if (name !== nameOf(target)) updateDocState(ctx, (s) => write(s, list, target === active ? renamed : active));
      return { id: idOf(renamed), name, ...listing(list, target === active ? renamed : active) };
    },
  }),

  defineCommand({
    id: 'clip.delete',
    title: 'Clip löschen',
    description:
      'Delete a clip with all its keys. The last clip cannot be deleted (use anim.clear to empty it). If the active clip is deleted, the next clip (else the previous one) becomes active. ' +
      'Example: { clip: "Walk" }. Returns `deleted` (name), `clips` (names in order) and `active`. One undo step.',
    params: z.object({ clip: refParam('') }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { clips, active } = read(docState(ctx));
      const target = findClip(clips, p.clip);
      if (clips.length === 1) throw new Error('The last clip cannot be deleted; empty it with anim.clear { all: true } instead');
      const at = clips.indexOf(target);
      const list = clips.filter((c) => c !== target);
      const next = target === active ? list[Math.min(at, list.length - 1)] : active;
      updateDocState(ctx, (s) => write(s, list, next));
      return { deleted: nameOf(target), ...listing(list, next) };
    },
  }),

  defineCommand({
    id: 'clip.reorder',
    title: 'Clip verschieben',
    description:
      'Move a clip to another place in the order (the order of the clip list and of the glTF animations). `index` is the new place, counted from 0 = first. Example: { clip: "Run", index: 0 } makes "Run" the first clip. ' +
      'Returns `clips` (names in order) and `active`. One undo step.',
    params: z.object({
      clip: refParam(''),
      index: z.number().int().min(0).describe('New place, 0 = first; at most the number of clips - 1.'),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { clips, active } = read(docState(ctx));
      const target = findClip(clips, p.clip);
      if (p.index >= clips.length) throw new Error(`index ${p.index} is beyond the last place (${clips.length - 1})`);
      const rest = clips.filter((c) => c !== target);
      const list = [...rest.slice(0, p.index), target, ...rest.slice(p.index)];
      if (list.every((c, i) => c === clips[i])) return listing(clips, active);
      updateDocState(ctx, (s) => write(s, list, active));
      return listing(list, active);
    },
  }),

  defineCommand({
    id: 'clip.activate',
    title: 'Clip aktivieren',
    description:
      'Make a clip the active one: the timeline, playback and every anim.* command work on the active clip from now on (fps and length are per clip, see anim.set_range). ' +
      'One undo step (undo switches back). Example: { clip: "Run" }. Returns `active` (name), `fps`, `frameCount` and `clips` (names in order).',
    params: z.object({ clip: refParam('') }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const { clips, active } = read(docState(ctx));
      const target = findClip(clips, p.clip);
      if (target !== active) updateDocState(ctx, (s) => write(s, clips, target));
      return { fps: target.fps, frameCount: target.frameCount, ...listing(clips, target) };
    },
  }),

  defineCommand({
    id: 'clip.preview_blend',
    title: 'Clip-Überblendung ansehen',
    description:
      'PREVIEW only: cross-fade two clips in the viewport of the visible document, to see how a game engine would blend them (a transition from one animation into the next). ' +
      'Both clips play from their first frame at their own fps (a clip whose `loop` is false holds its last frame, any other loops); the weight goes from 0 (all `from`) to 1 (all `to`) over `duration` seconds, then `to` plays on until clip.stop_preview, any change of the document, edit mode, another document or normal playback. ' +
      'Positions and scales are mixed linearly, rotations by slerp (shortest way), per object. Nothing is stored, nothing is exported, the document and its undo history are not changed. ' +
      'Example: { from: "Idle", to: "Walk", duration: 0.5 }. Returns `from`, `to` and `duration`. Needs the editor window.',
    params: z.object({
      from: refParam('The clip that fades out.'),
      to: refParam('The clip that fades in.'),
      duration: z.number().min(0).max(30).default(0.5).describe('Length of the cross-fade in seconds (0 = switch at once). Default 0.5.'),
    }),
    formats: FREE_ONLY,
    history: false,
    run(ctx, p) {
      const preview = ctx.services.clipPreview;
      if (!preview) throw new Error('The blend preview needs the editor window; it is not available here');
      if (docState(ctx).edit) throw new Error('The blend preview shows the animated pose: leave edit mode first (edit.toggle)');
      const { clips } = read(docState(ctx));
      const from = findClip(clips, p.from);
      const to = findClip(clips, p.to);
      preview.start(from, to, p.duration);
      return { from: nameOf(from), to: nameOf(to), duration: p.duration };
    },
  }),

  defineCommand({
    id: 'clip.stop_preview',
    title: 'Clip-Überblendung beenden',
    description: 'Stop the blend preview of clip.preview_blend and show the document at the playhead again. Changes nothing in the document. Returns `stopped` (whether a preview was running is not reported).',
    params: z.object({}),
    formats: FREE_ONLY,
    history: false,
    run(ctx) {
      ctx.services.clipPreview?.stop();
      return { stopped: true };
    },
  }),

  defineCommand({
    id: 'scene.set_root',
    title: 'Root-Objekt setzen',
    description:
      'Set the ROOT OBJECT of the document, or clear it with `objectId: null`: the object whose horizontal movement counts as root motion, for clips with `rootMotion: "remove"` (clip.update). ' +
      'In a glTF export such a clip takes the movement of this object in X and Z (world, since frame 0) out, so the character stays in place while height and rotation stay; the removed movement is written into the animation as extras.tessel.rootMotion. ' +
      'Only for an object without a parent. It is stored in the file and cleared by itself when the object is deleted. Example: { objectId: "Body" }. Returns `root` (name or null). One undo step.',
    params: z.object({ objectId: z.string().min(1).nullable().describe('The object (id, exact name, or a glob that matches exactly one object), or null for none.') }),
    formats: FREE_ONLY,
    run(ctx, p) {
      const state = docState(ctx);
      if (p.objectId === null) {
        if (state.rootObject !== undefined) updateDocState(ctx, (s) => omitRoot(s));
        return { root: null };
      }
      const id = resolveObjectId(state, p.objectId);
      const obj = state.objects[id];
      if (obj.parentId !== undefined && state.objects[obj.parentId]) throw new Error(`"${obj.name}" has a parent object; only an object without a parent can be the root. Detach it first (scene.set_parent) or pick its parent`);
      if (state.rootObject !== id) updateDocState(ctx, (s) => ({ ...s, rootObject: id }));
      return { root: obj.name };
    },
  }),

  defineCommand({
    id: 'clip.update',
    title: 'Clip-Einstellungen ändern',
    description:
      'Change the settings of a clip. `loop` true = the clip plays in a loop (the timeline loop button writes this too), false = it plays once; a clip that was never given a setting (clip.list shows loop null) follows the loop button of the timeline. ' +
      "`rootMotion`: 'keep' (default) writes the movement of the root as it is; 'remove' takes the horizontal movement (X and Z in world, since frame 0) of the ROOT OBJECT (scene.set_root) out of the glTF export, so the character stays in place; height and rotation stay, and the removed movement is written into the glTF animation as extras.tessel.rootMotion. Without a root object the export warns and writes the movement as animated. " +
      'Example: { clip: "Walk", loop: true, rootMotion: "remove" }. Give at least one of loop and rootMotion. Returns `name`, `loop`, `rootMotion`. One undo step.',
    params: z.object({
      clip: refParam('Default: the active clip.').optional(),
      loop: z.boolean().optional().describe('true = loop, false = play once.'),
      rootMotion: z.enum(['keep', 'remove']).optional().describe("'keep' = as animated, 'remove' = take the horizontal root movement out of the export."),
    }),
    formats: FREE_ONLY,
    run(ctx, p) {
      if (p.loop === undefined && p.rootMotion === undefined) throw new Error('Give at least one of loop or rootMotion');
      const { clips, active } = read(docState(ctx));
      const target = p.clip === undefined ? active : findClip(clips, p.clip);
      const changed = withInfo(target, { ...(p.loop !== undefined ? { loop: p.loop } : {}), ...(p.rootMotion !== undefined ? { rootMotion: p.rootMotion } : {}) });
      const list = clips.map((c) => (c === target ? changed : c));
      // `loop: false` on a clip without a setting is a change: the timeline's loop button decides for clips without one.
      const same = changed.clip!.loop === target.clip!.loop && (changed.clip!.rootMotion ?? 'keep') === (target.clip!.rootMotion ?? 'keep');
      if (!same) updateDocState(ctx, (s) => write(s, list, target === active ? changed : active));
      return { name: nameOf(changed), loop: changed.clip!.loop ?? null, rootMotion: changed.clip!.rootMotion ?? 'keep' };
    },
  }),
];
