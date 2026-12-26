// Animation tools on top of keys: visibility intervals (anim.show / anim.hide), what applies before the first
// key (anim.set_hold_before), motion presets (anim.preset), the timeline overview (anim.timeline) and the
// animation check (anim.check, anim.clear_warnings). The logic lives in core/anim*.ts.
import { z } from 'zod';
import { MAX_KEY_FRAME, animationChannels, holdsBefore, withTracks, type AnimationChannel } from '../animation';
import { presetChannels, presetNames, PRESET_HINT, applyPreset, resolvePreset } from '../animPresets';
import { everyFrameNote } from '../parentKeys';
import { cameraRanges, animationTimeline } from '../animTimeline';
import { visibilitySpans, writeVisibility } from '../animVisibility';
import { checkAnimation, collisionWarnings, withWrites, withoutWrites } from '../animWrites';
import { own } from '../state';
import type { AnimWrite, Animation, ObjectTrack } from '../types';
import { animationOf, commit, rangeWarning, seconds, targets } from './anim';
import { armatureIdParam, boneMode, bonesParam, boneTimeline } from './animBones';
import { defineCommand, docState, type CommandContext } from './registry';

const refHint = 'Each entry is an object id, an exact object name or a glob pattern with * and ? (case-sensitive); a pattern stands for all objects it matches.';
const idsParam = z.array(z.string()).optional().describe(`Objects. ${refHint} Default (if groupId is not given either): the current selection.`);
const groupParam = z.string().optional().describe('Group id or group name: all objects inside it, including nested groups, are included.');
const secondsParam = z.number().finite().min(0).max(100_000);
const frameParam = z.number().int().min(0).max(MAX_KEY_FRAME);

const TIME_PARAMS_HINT =
  'Times are given EITHER in seconds (`from`, `to`, `duration`) OR in frames (`fromFrame`, `toFrame`, `durationFrames`; integers from 0, as in the other anim tools); seconds are rounded to the nearest frame (frame = seconds * fps).';

/** A frame from either a time in seconds or a frame number (whichever is given), or undefined. */
function frameFrom(animation: Animation, secondsValue: number | undefined, frame: number | undefined, what: string): number | undefined {
  if (secondsValue !== undefined && frame !== undefined) throw new Error(`Give ${what} either in seconds or as a frame, not both`);
  if (frame !== undefined) return frame;
  if (secondsValue !== undefined) return Math.min(MAX_KEY_FRAME, Math.round(secondsValue * animation.fps));
  return undefined;
}

type TrackDraft = { -readonly [K in keyof ObjectTrack]: ObjectTrack[K] };

/** anim.show / anim.hide: one command definition for both values. */
function visibilityCommand(value: boolean) {
  const verb = value ? 'show' : 'hide';
  return defineCommand({
    id: `anim.${verb}`,
    title: value ? 'Einblenden (Intervall)' : 'Ausblenden (Intervall)',
    description:
      `${value ? 'Show' : 'Hide'} objects during an interval of the animation: from \`from\` (seconds) / \`fromFrame\` up to (NOT including) \`to\` / \`toFrame\`; ` +
      `without an end the objects stay ${value ? 'shown' : 'hidden'} from the start of the interval on (later visibility keys are removed). ${TIME_PARAMS_HINT} ` +
      `Outside the interval the objects keep the visibility they had; with \`only: true\` they are ${value ? 'hidden' : 'shown'} everywhere else ` +
      `(e.g. anim.show { from: 5, only: true } = "appears at second 5"). Visibility switches exactly at frames; keys that would change nothing are left out. ` +
      'Before the first visibility key an object shows its STATIC visibility (unless anim.set_hold_before says otherwise), so a single key never reaches back to frame 0. ' +
      'Targets: `ids` plus all objects inside `groupId`; with neither, the selection. ' +
      `Returns \`ids\`, \`fromFrame\`, \`toFrame\` (null = open end), \`fromTime\` / \`toTime\` (seconds) and per object its visibility \`spans\` [{ from, to (exclusive, null = to the end), visible }]. One undo step.`,
    params: z.object({
      ids: idsParam,
      groupId: groupParam,
      from: secondsParam.optional().describe('Start in seconds (or use fromFrame).'),
      to: secondsParam.optional().describe('End in seconds, exclusive; omit for "from then on".'),
      fromFrame: frameParam.optional().describe('Start frame (or use from).'),
      toFrame: frameParam.optional().describe('End frame, exclusive; omit for "from then on".'),
      only: z.boolean().default(false).describe(`${value ? 'Hidden' : 'Shown'} everywhere outside the interval.`),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const animation = animationOf(state);
      const from = frameFrom(animation, p.from, p.fromFrame, 'the start');
      if (from === undefined) throw new Error('Give the start of the interval: from (seconds) or fromFrame');
      const to = frameFrom(animation, p.to, p.toFrame, 'the end');
      if (to !== undefined && to <= from) throw new Error(`The end (frame ${to}) must come after the start (frame ${from})`);
      const ids = targets(state, p.ids, p.groupId);
      const entries = ids.map((id): [string, ObjectTrack] => {
        const track = own(animation.tracks, id);
        const visible = writeVisibility(track, state.objects[id].visible, value, from, to, p.only);
        return [id, { ...track, visible }];
      });
      const unchanged = entries.filter(([id, t]) => JSON.stringify(own(animation.tracks, id)?.visible ?? []) === JSON.stringify(t.visible));
      const next = unchanged.length < entries.length ? withTracks(animation, entries) : animation;
      if (next !== animation) commit(ctx, next);
      const range = rangeWarning(next, to ?? from);
      const warnings = [
        ...(unchanged.length > 0
          ? [
              `${unchanged.length} of the objects ${unchanged.length === 1 ? 'was' : 'were'} already ${value ? 'shown' : 'hidden'} in that interval, so nothing changed for ${unchanged.length === 1 ? 'it' : 'them'}` +
                `${value ? ' (to make an object appear at that time, add only: true or hide it before with anim.hide)' : ''}.`,
            ]
          : []),
        ...(range.warnings ?? []),
      ];
      return {
        ids,
        fromFrame: from,
        toFrame: to ?? null,
        fromTime: seconds(next, from),
        toTime: to === undefined ? null : seconds(next, to),
        objects: ids.map((id) => ({ id, name: state.objects[id].name, spans: spansOut(own(next.tracks, id), state.objects[id].visible) })),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  });
}

const spansOut = (track: ObjectTrack | undefined, staticVisible: boolean) =>
  visibilitySpans(track, staticVisible).map((s) => ({ from: s.from, to: s.to === Infinity ? null : s.to, visible: s.visible }));


function presetRun(ctx: CommandContext, p: z.infer<typeof presetParams>) {
  const state = docState(ctx);
  const animation = animationOf(state);
  const name = resolvePreset(p.preset);
  const from = frameFrom(animation, p.from, p.fromFrame, 'the start');
  if (from === undefined) throw new Error('Give the start: from (seconds) or fromFrame');
  const length = frameFrom(animation, p.duration, p.durationFrames, 'the duration') ?? Math.max(1, Math.round(animation.fps));
  if (length < 1) throw new Error('The duration must be at least one frame');
  const to = from + length;
  if (to > MAX_KEY_FRAME) throw new Error(`The preset would end beyond frame ${MAX_KEY_FRAME}`);
  const ids = targets(state, p.ids, p.groupId);
  const outcome = applyPreset(state, ids, name, from, to, p.params ?? {});
  const fresh = ids.flatMap((id) => presetChannels(name).map((channel): AnimWrite => ({ id, channel, from, to, by: `anim.preset:${name}` })));
  const collisions = collisionWarnings(state, animation, fresh, 'merged');
  const next = withWrites(withTracks(animation, outcome.tracks), fresh);
  commit(ctx, next);
  const range = rangeWarning(next, to);
  const warnings = [...collisions, ...everyFrameNote(state, outcome.every), ...(range.warnings ?? [])];
  return {
    preset: name,
    ids,
    fromFrame: from,
    toFrame: to,
    fromTime: seconds(next, from),
    toTime: seconds(next, to),
    channels: outcome.channels,
    keyFrames: outcome.keyFrames.length > 40 ? { count: outcome.keyFrames.length, first: outcome.keyFrames[0], last: outcome.keyFrames[outcome.keyFrames.length - 1] } : outcome.keyFrames,
    mergedKeys: outcome.merged,
    objects: outcome.objects,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

const presetParams = z.object({
  ids: idsParam,
  groupId: groupParam,
  preset: z
    .string()
    .describe(`One of ${presetNames.join(', ')} or their German names fallen, umkippen, aufploppen, hüpfen, wackeln, schweben.`),
  from: secondsParam.optional().describe('Start in seconds (or use fromFrame).'),
  fromFrame: frameParam.optional().describe('Start frame (or use from).'),
  duration: z.number().finite().positive().max(100_000).optional().describe('Length in seconds (or use durationFrames). Default: 1 second.'),
  durationFrames: z.number().int().min(1).max(MAX_KEY_FRAME).optional().describe('Length in frames (or use duration).'),
  params: z
    .object({
      height: z.number().finite().min(-1000).max(1000).optional(),
      count: z.number().finite().min(0.25).max(100).optional(),
      angle: z.number().finite().min(-3600).max(3600).optional(),
      direction: z.number().finite().optional(),
      overshoot: z.number().finite().min(0).max(5).optional(),
      hide: z.boolean().optional(),
    })
    .optional()
    .describe('Tuning of the preset; see the description for what each preset reads.'),
});

export const animToolCommands = [
  visibilityCommand(true),
  visibilityCommand(false),

  defineCommand({
    id: 'anim.set_hold_before',
    title: 'Wert vor dem ersten Key',
    description:
      'Choose per object and channel what applies BEFORE the first key: `holdBefore: true` = the value of the first key holds (the default for position, rotation and scale), ' +
      "`false` = the object's static value applies (the default for visible: an object with one 'hidden' key at second 20 is shown until second 20). " +
      "`channels`: any of 'position', 'rotation', 'scale', 'visible' (default ['visible']); only channels that have keys are affected. " +
      'Targets: `ids` plus all objects inside `groupId`; with neither, the selection. Returns `changed` (object ids). One undo step.',
    params: z.object({
      ids: idsParam,
      groupId: groupParam,
      channels: z.array(z.enum(animationChannels)).min(1).default(['visible']),
      holdBefore: z.boolean(),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const animation = animationOf(state);
      const ids = targets(state, p.ids, p.groupId);
      const entries: [string, ObjectTrack][] = [];
      for (const id of ids) {
        const track = own(animation.tracks, id);
        if (!track) continue;
        const channels = p.channels.filter((c: AnimationChannel) => (track[c]?.length ?? 0) > 0 && holdsBefore(track, c) !== p.holdBefore);
        if (channels.length === 0) continue;
        const draft: TrackDraft = { ...track, holdBefore: { ...track.holdBefore } };
        for (const c of channels) (draft.holdBefore as Record<string, boolean>)[c] = p.holdBefore;
        entries.push([id, draft]);
      }
      if (entries.length > 0) commit(ctx, withTracks(animation, entries));
      return { changed: entries.map(([id]) => id), holdBefore: p.holdBefore, channels: p.channels };
    },
  }),

  defineCommand({
    id: 'anim.preset',
    title: 'Bewegungsvorlage anwenden',
    description:
      `Apply a ready-made motion to objects from \`from\` / \`fromFrame\` for \`duration\` / \`durationFrames\` (default 1 s). ${TIME_PARAMS_HINT} ${PRESET_HINT} ` +
      'Presets are LAYERED on the existing animation instead of replacing it: on each frame of the preset the object\'s current animated pose there is taken and the preset applied to it, ' +
      'and existing keys inside the range are sampled into the new keys (reported as `mergedKeys`), so e.g. a pop on frames where the object already shrinks pops the shrunken object. ' +
      'Each object moves on its own (its own bounding box). Keys are written on every frame of the preset (at most 121 frames) as linear keys. ' +
      'When earlier motions wrote the same frames of the same channels, `warnings` says so. ' +
      'Targets: `ids` plus all objects inside `groupId`; with neither, the selection. Returns `preset`, `ids`, `fromFrame`, `toFrame`, times, `channels`, `keyFrames`, `mergedKeys` and per object its pose at the start and end. One undo step.',
    params: presetParams,
    run: presetRun,
  }),

  defineCommand({
    id: 'anim.timeline',
    title: 'Zeitachsen-Übersicht',
    description:
      `A compact overview of what is animated when, between \`from\` / \`fromFrame\` and \`to\` / \`toFrame\` (default: the whole animation). ${TIME_PARAMS_HINT} ` +
      "Returns `fps`, `fromFrame`, `toFrame` and `objects`: per animated object with changes in the range `{ id, name, channels: { position | rotation | scale: { keys, firstFrame, lastFrame, moving: [{ from, to }] } }, visibility?: [{ from, to (exclusive), visible }], hiddenThroughout? }` " +
      '- `moving` lists the frame ranges in which the value changes (a jump has from === to). `camera`: the frame ranges in which the animated camera moves or cuts. ' +
      '`issues`: what anim.check finds in the range. `ids` / `groupId` limit the objects; `includeStill: true` also lists animated objects without changes in the range. Changes nothing. ' +
      'BONES: with `armatureId` (+ `bones`, names or ids) it returns `{ id, name, bones: [{ id, name, channels: { position | rotation | scale: { keys, firstFrame, lastFrame, moving } } }] }` for the bones of that armature instead of the objects (offsets from rest in the bone\'s own frame). Example: { armatureId: "Armature", fromFrame: 0, toFrame: 48 }.',
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Objects. ${refHint} Default: all animated objects.`),
      armatureId: armatureIdParam,
      bones: bonesParam,
      groupId: groupParam,
      from: secondsParam.optional(),
      to: secondsParam.optional(),
      fromFrame: frameParam.optional(),
      toFrame: frameParam.optional(),
      includeStill: z.boolean().default(false),
    }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const animation = animationOf(state);
      const from = frameFrom(animation, p.from, p.fromFrame, 'the start') ?? 0;
      const to = frameFrom(animation, p.to, p.toFrame, 'the end') ?? animation.frameCount - 1;
      if (to < from) throw new Error('The end must not come before the start');
      const boneArmature = boneMode(p);
      if (boneArmature !== null) return { fps: animation.fps, frameCount: animation.frameCount, fromFrame: from, toFrame: to, ...boneTimeline(ctx, { ...p, armatureId: boneArmature, from, to }) };
      const ids = p.ids === undefined && p.groupId === undefined ? undefined : targets(state, p.ids, p.groupId);
      const objects = animationTimeline(state, from, to, ids, p.includeStill).map((o) => ({
        ...o,
        ...(o.visibility ? { visibility: o.visibility.map((s) => ({ ...s, to: s.to === Infinity ? null : s.to })) } : {}),
      }));
      const issues = checkAnimation(state, ids).filter((i) => i.to >= from && i.from <= to);
      return {
        fps: animation.fps,
        frameCount: animation.frameCount,
        fromFrame: from,
        toFrame: to,
        objects,
        camera: cameraRanges(animation, from, to),
        issues: issues.map((i) => ({ kind: i.kind, id: i.id, name: i.name, ...(i.channel ? { channel: i.channel } : {}), from: i.from, to: i.to, message: i.message })),
      };
    },
  }),

  defineCommand({
    id: 'anim.check',
    title: 'Animation prüfen',
    description:
      'Check the animation for mistakes and list every finding. Kinds: ' +
      "'overlap' = two motion commands (anim.add_motion, anim.follow_path, anim.preset, anim.camera_orbit) wrote the same frames of the same channel of an object (or of the camera) - " +
      'the later one decides those frames, which is how "first shrink, then pop up" ends up 20 times too large when both land on the same frames; ' +
      "'single_visibility_key' = an object has exactly one visibility key (it says from when it is shown / hidden; before it the static visibility applies unless holdBefore is set); " +
      "'keys_beyond_end' = keys after the last frame of the animation (not played). " +
      'Returns `issues: [{ kind, id, name, channel?, from, to, message }]` and `count`. `ids` / `groupId` limit the objects (camera findings are always included). ' +
      'Overlap findings stay until the motions are removed (anim.clear) or acknowledged with anim.clear_warnings. Changes nothing.',
    params: z.object({
      ids: z.array(z.string()).optional().describe(`Objects. ${refHint} Default: all objects.`),
      groupId: groupParam,
    }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const ids = p.ids === undefined && p.groupId === undefined ? undefined : targets(state, p.ids, p.groupId);
      const issues = checkAnimation(state, ids);
      return { count: issues.length, issues };
    },
  }),

  defineCommand({
    id: 'anim.clear_warnings',
    title: 'Animations-Warnungen quittieren',
    description:
      'Acknowledge overlap warnings: forgets which frame ranges earlier motion commands wrote (for the targets, or with `all: true` for everything including the camera), ' +
      'so anim.check no longer reports overlaps between those motions. Keys are not changed. Returns `forgotten` (number of log entries). One undo step.',
    params: z.object({
      ids: idsParam,
      groupId: groupParam,
      all: z.boolean().default(false),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const animation = animationOf(state);
      const ids = p.all ? null : new Set(targets(state, p.ids, p.groupId));
      const next = withoutWrites(animation, (w) => ids === null || ids.has(w.id));
      const forgotten = (animation.writes?.length ?? 0) - (next.writes?.length ?? 0);
      if (forgotten > 0) commit(ctx, next);
      return { forgotten };
    },
  }),
];
