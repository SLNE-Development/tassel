// The camera as a shot list: camera.shots_set turns shots into camera keys with hard cuts, camera.shots_get
// reads them back. The logic lives in core/cameraShots.ts.
import { z } from 'zod';
import { DEFAULT_CAMERA_FOV, MAX_KEY_FRAME } from '../animation';
import { collisionWarnings, withWrites, withoutWrites } from '../animWrites';
import { SHOT_HINT, makeShot, shotKeys, shotWarnings, shotsInSync, validateShots } from '../cameraShots';
import { shotMoves } from '../types';
import type { AnimWrite, Animation, CameraShot } from '../types';
import { animationOf, commit, rangeWarning, seconds } from './anim';
import { TIME_PARAMS_HINT, frameFrom } from './animTools';
import { defineCommand, docState } from './registry';

const num = z.number().finite();
const vec3 = z.tuple([num, num, num]);
const secondsParam = z.number().finite().min(0).max(100_000);
const frameParam = z.number().int().min(0).max(MAX_KEY_FRAME);

const shotParam = z.object({
  name: z.string().min(1).max(200).describe('Name of the shot, e.g. "Totale" or "Close-up sign".'),
  from: secondsParam.optional().describe('Start in seconds (or fromFrame).'),
  to: secondsParam.optional().describe('End in seconds, exclusive: the next shot may start here (or toFrame).'),
  fromFrame: frameParam.optional(),
  toFrame: frameParam.optional().describe('End frame, exclusive.'),
  position: vec3.describe('World-space camera position at the start of the shot (meters, Y up).'),
  target: vec3.describe('World-space point the camera looks at at the start of the shot.'),
  fov: z.number().min(1).max(179).default(DEFAULT_CAMERA_FOV).describe('Vertical field of view in degrees.'),
  move: z.enum(shotMoves).default('static'),
  ease: z.enum(['linear', 'smooth']).default('smooth'),
  amount: num.optional().describe('Strength of the move (see the description); default per move.'),
});

const shotOut = (animation: Animation, shot: CameraShot) => ({
  ...shot,
  fromTime: seconds(animation, shot.from),
  toTime: seconds(animation, shot.to),
  lastFrame: shot.to - 1,
});

export const shotCommands = [
  defineCommand({
    id: 'camera.shots_set',
    title: 'Kamera-Shotliste festlegen',
    formats: ['free'],
    description:
      'Define the animated camera as a list of SHOTS, like an editor would: each shot shows the frames from its start up to (not including) its end, starting at `position` looking at `target` with `fov`, ' +
      `and makes one simple \`move\` during the shot. ${SHOT_HINT} ${TIME_PARAMS_HINT} ` +
      'Between shots the camera CUTS hard (the last key of a shot is a step key); shots must not overlap (a gap between shots holds the last pose of the shot before). ' +
      'The shots replace ALL camera keys (with `keepOtherKeys: true` only those inside the shots\' overall frame range) and are stored, so camera.shots_get returns them and the timeline shows them. An empty list removes the shot list (and, unless keepOtherKeys, all camera keys). ' +
      'Every shot is checked on its first, middle and last frame with the scene as animated there: `warnings` per shot says when the camera is INSIDE an object or the target is HIDDEN behind another object. ' +
      'Returns `shots` (with times, keys written and warnings), `cameraKeys` and a flat `warnings` list. One undo step.',
    params: z.object({
      shots: z.array(shotParam).max(1000),
      keepOtherKeys: z.boolean().default(false).describe('Keep camera keys outside the frame range of the shots.'),
      check: z.boolean().default(true).describe('Check every shot for a camera inside an object or a hidden target.'),
    }),
    run(ctx, p) {
      const state = docState(ctx);
      const animation = animationOf(state);
      const shots = validateShots(
        p.shots.map((s, i) => {
          const from = frameFrom(animation, s.from, s.fromFrame, `the start of shot ${i + 1}`);
          const to = frameFrom(animation, s.to, s.toFrame, `the end of shot ${i + 1}`);
          if (from === undefined || to === undefined) throw new Error(`Shot "${s.name}": give its start and end (from / to in seconds, or fromFrame / toFrame)`);
          return makeShot({ ...s, from, to });
        }),
      );
      const keysPerShot = shots.map(shotKeys);
      let camera = keysPerShot.flat();
      if (p.keepOtherKeys && shots.length > 0) {
        const first = shots[0].from;
        const last = shots[shots.length - 1].to - 1;
        camera = [...animation.camera.filter((k) => k.frame < first), ...camera, ...animation.camera.filter((k) => k.frame > last)];
      } else if (p.keepOtherKeys) camera = [...animation.camera];
      const fresh: AnimWrite[] = shots.map((s) => ({ id: '', channel: 'camera', from: s.from, to: s.to - 1, by: `camera.shots_set:${s.name}` }));
      // Earlier shot lists are replaced as a whole, so only other camera motions count as overlapping.
      const base = withoutWrites(animation, (w) => w.id === '' && w.by.startsWith('camera.shots_set'));
      const collisions = collisionWarnings(state, base, fresh, 'replaced');
      let next: Animation = withWrites({ ...base, camera }, fresh);
      if (shots.length > 0) next = { ...next, shots };
      else if (next.shots) {
        const { shots: _, ...rest } = next;
        next = rest;
      }
      commit(ctx, next);
      const checked = shots.map((shot, i) => ({ ...shotOut(next, shot), keysWritten: keysPerShot[i].length, warnings: p.check ? shotWarnings(docState(ctx), shot) : [] }));
      const lastFrame = shots.length > 0 ? shots[shots.length - 1].to - 1 : 0;
      const warnings = [...checked.flatMap((s) => s.warnings.map((w) => w.message)), ...collisions, ...(rangeWarning(next, lastFrame).warnings ?? [])];
      return { shots: checked, cameraKeys: next.camera.length, ...(warnings.length > 0 ? { warnings } : {}) };
    },
  }),

  defineCommand({
    id: 'camera.shots_get',
    title: 'Kamera-Shotliste abfragen',
    formats: ['free'],
    description:
      'Read the camera shot list made by camera.shots_set: `shots` [{ name, from, to (exclusive), lastFrame, fromTime, toTime, position, target, fov, move, ease, amount? }] (empty if there is none), ' +
      '`inSync` (false when the camera keys inside the shots were changed by hand since) and, with `check: true`, per shot `warnings` (camera inside an object, target hidden). Changes nothing.',
    params: z.object({ check: z.boolean().default(false) }),
    history: false,
    run(ctx, p) {
      const state = docState(ctx);
      const animation = animationOf(state);
      const shots = animation.shots ?? [];
      return {
        fps: animation.fps,
        shots: shots.map((s) => ({ ...shotOut(animation, s), ...(p.check ? { warnings: shotWarnings(state, s) } : {}) })),
        inSync: shotsInSync(animation),
        cameraKeys: animation.camera.length,
      };
    },
  }),
];
