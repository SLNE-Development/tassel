// Transient state of weight painting in the Paint workspace: what the brush paints (texture or skin weights), the bone,
// the mode and the brush. Not in the document: a change is there at once.
import { useMemo } from 'react';
import { create } from 'zustand';
import { selectDocState, useApp } from '../../app/store';
import { evaluateObject } from '../../core/modifiers/evaluate';
import { own } from '../../core/state';
import type { Armature, Bone, DocState, SceneObject } from '../../core/types';
import type { StrokeMode } from '../../core/rig/weightPaint';

export const paintTargets = ['texture', 'weights'] as const;
export type PaintTargetKind = (typeof paintTargets)[number];

export const MIN_WEIGHT_BRUSH = 8;
export const MAX_WEIGHT_BRUSH = 600;

export interface WeightPaintState {
  /** What the brush paints on in the Paint workspace; `weights` only has an effect while the active object is a skinned mesh. */
  target: PaintTargetKind;
  mode: StrokeMode;
  /** The bone painted with (an id); null or one that is gone = the first deforming bone. */
  bone: string | null;
  /** Bone ids whose weights the brush leaves alone. */
  locked: readonly string[];
  /** Brush diameter in screen pixels. */
  size: number;
  strength: number;
  /** Paint the other side too (the `.L`/`.R` bone across local X). */
  mirror: boolean;
  /** The automatic weights job started from the panel, to show its progress. */
  autoJob: string | null;
}

export const useWeightPaint = create<WeightPaintState>(() => ({
  target: 'texture',
  mode: 'add',
  bone: null,
  locked: [],
  size: 80,
  strength: 0.25,
  mirror: false,
  autoJob: null,
}));

/** The skinned mesh the weight brush would paint on, with what is missing if it cannot. */
export interface WeightTarget {
  object: SceneObject;
  armatureObject: SceneObject & { readonly armature: Armature };
  /** The bones that can be painted with: all that deform. */
  bones: readonly Bone[];
  /** The bone painted with. */
  bone: Bone | null;
  /** `modifiers`: a modifier is on, so the vertices shown are not the base vertices that hold the weights. */
  problem: 'modifiers' | null;
}

/** The weight target of the active object in `state`, or null when it is not a mesh bound to an armature. */
export function weightTargetOf(state: DocState, ui: Pick<WeightPaintState, 'bone'> = useWeightPaint.getState()): WeightTarget | null {
  const object = state.activeId ? state.objects[state.activeId] : undefined;
  if (!object?.skin || state.edit || object.armature) return null;
  const armatureObject = own(state.objects, object.skin.armatureId);
  if (!armatureObject?.armature) return null;
  const bones = armatureObject.armature.bones.filter((b) => b.deform !== false);
  const bone = bones.find((b) => b.id === ui.bone) ?? bones[0] ?? null;
  const rest = evaluateObject(state, object.id).mesh;
  // Weights belong to the base vertices; `evaluateObject` returns the base mesh itself while no modifier is on.
  const problem = rest !== object.mesh ? 'modifiers' : null;
  return { object, armatureObject: armatureObject as WeightTarget['armatureObject'], bones, bone, problem };
}

/** The current target of the weight brush, or null. */
export const currentWeightTarget = (): WeightTarget | null => weightTargetOf(selectDocState(useApp.getState()));

/** Whether the Paint workspace paints weights right now: that target is chosen, and the active object has weights (even if something stops it from painting them: `problem`). */
export function weightsActive(): boolean {
  return useApp.getState().workspace === 'paint' && useWeightPaint.getState().target === 'weights' && currentWeightTarget() !== null;
}

/** For components: follows the document and the choices of the store. */
export function useWeightTarget(): WeightTarget | null {
  const state = useApp(selectDocState);
  const bone = useWeightPaint((s) => s.bone);
  return useMemo(() => weightTargetOf(state, { bone }), [state, bone]);
}

export const setPaintTarget = (target: PaintTargetKind): void => useWeightPaint.setState({ target });
export const setWeightMode = (mode: StrokeMode): void => useWeightPaint.setState({ mode });
export const setWeightBone = (bone: string): void => useWeightPaint.setState({ bone });

export function toggleLocked(bone: string): void {
  useWeightPaint.setState((s) => ({ locked: s.locked.includes(bone) ? s.locked.filter((b) => b !== bone) : [...s.locked, bone] }));
}

export function setWeightSize(size: number): void {
  useWeightPaint.setState({ size: Math.round(Math.min(MAX_WEIGHT_BRUSH, Math.max(MIN_WEIGHT_BRUSH, size))) });
}

/** One step of `[` / `]` for the weight brush: 10 %, at least 2 px. */
export function stepWeightSize(direction: 1 | -1): void {
  const { size } = useWeightPaint.getState();
  setWeightSize(size + direction * Math.max(2, Math.round(size * 0.1)));
}

export function setWeightStrength(strength: number): void {
  useWeightPaint.setState({ strength: Math.min(1, Math.max(0, strength)) });
}
