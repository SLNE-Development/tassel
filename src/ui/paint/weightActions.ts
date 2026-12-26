import { execute, useApp } from '../../app/store';
import { FREE_ONLY } from '../../core/formats';
import { strokeModes } from '../../core/rig/weightPaint';
import { getT, type Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { notifyError, notifyInfo, notifySuccess } from '../toast';
import { currentWeightTarget, setPaintTarget, setWeightMode, useWeightPaint, weightsActive } from './weightStore';

type Text = (t: Dictionary) => string;
type Define = (action: Omit<Action, 'title' | 'group'> & { title: Text; group: 'paint' }) => Action;

const inPaint = () => useApp.getState().workspace === 'paint';
/** The active object is a mesh bound to an armature: it has weights to paint. */
const skinned = () => inPaint() && currentWeightTarget() !== null;

/** Cleans up the weights of the active mesh: `skin.normalize`. */
export async function normalizeActive(): Promise<void> {
  const target = currentWeightTarget();
  if (!target) return;
  try {
    const result = (await execute('skin.normalize', { ids: [target.object.id] })) as { meshes: { changed: number }[] };
    const t = getT().weightPaint;
    notifySuccess(t.normalize, t.normalized(result.meshes[0]?.changed ?? 0));
  } catch (error) {
    notifyError(error);
  }
}

/** Starts the background job for the active mesh (`skin.auto_weights`); its progress is shown in the panel and in the activity list. */
export async function autoWeightsActive(): Promise<void> {
  const target = currentWeightTarget();
  if (!target) return;
  try {
    const { jobId } = (await execute('skin.auto_weights', { ids: [target.object.id] })) as { jobId: string };
    useWeightPaint.setState({ autoJob: jobId });
  } catch (error) {
    notifyError(error);
  }
}

/** The actions of weight painting: switching the target and the mode, cleaning up and computing weights. No default keys: the paint workspace's keys are taken by the texture brush. */
export const weightPaintActions = (action: Define): Action[] =>
  weightActionList(action).map((a) => ({ ...a, formats: FREE_ONLY }));

const weightActionList = (action: Define): Action[] => [
  action({ id: 'paint.target_texture', title: (t) => t.weightPaint.actions.targetTexture, group: 'paint', available: skinned, run: () => setPaintTarget('texture') }),
  action({ id: 'paint.target_weights', title: (t) => t.weightPaint.actions.targetWeights, group: 'paint', available: skinned, run: () => setPaintTarget('weights') }),
  ...strokeModes.map((mode) =>
    action({ id: `paint.weight_mode_${mode}`, title: (t) => t.weightPaint.modeAction(t.weightPaint.modes[mode]), group: 'paint', available: weightsActive, run: () => setWeightMode(mode) }),
  ),
  action({ id: 'paint.weight_mirror', title: (t) => t.weightPaint.actions.mirror, group: 'paint', available: weightsActive, run: () => useWeightPaint.setState((s) => ({ mirror: !s.mirror })) }),
  action({ id: 'paint.weight_normalize', title: (t) => t.weightPaint.actions.normalize, group: 'paint', command: 'skin.normalize', available: skinned, run: normalizeActive }),
  action({
    id: 'paint.weight_auto',
    title: (t) => t.weightPaint.actions.autoWeights,
    group: 'paint',
    command: 'skin.auto_weights',
    available: skinned,
    run: () => {
      if (!currentWeightTarget()) return notifyInfo(getT().weightPaint.noBone, getT().weightPaint.noBoneHint);
      return autoWeightsActive();
    },
  }),
];
