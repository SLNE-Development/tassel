// How much memory a document's undo history holds, and the trimming that keeps it within a budget.
//
// States are immutable and share what did not change, so a snapshot only costs what the next newer one does
// not share with it: the two are compared by reference, and only what differs is looked into. The numbers are
// estimates for the webview's heap, not measurements.
import { unsharedEvaluation } from './modifiers/evaluate';
import type { Doc, DocState, PolyMesh, SceneObject } from './types';

/**
 * Bytes the past states of ONE document may hold on their own, on top of the step limit. The webview's heap
 * holds every open document and ends at about 4 GB, on machines with little memory at about 2 GB: several
 * documents with a full history have to fit.
 */
export const HISTORY_BUDGET = 256 * 1024 * 1024;

/** Undo steps that stay however large they are. */
export const MIN_STEPS = 5;

/** The budget in force; tests lower it. */
export const historyLimits = { bytes: HISTORY_BUDGET };

const OBJECT = 32;
const PROPERTY = 32;
const ARRAY = 16;
const SLOT = 4;
const NUMBER = 8;
/** Strings from this length on (image data) are counted once per comparison, however often they are held. */
const LARGE_STRING = 10_000;

interface Seen {
  readonly meshes: Set<object>;
  readonly strings: string[];
}

type Fields = Readonly<Record<string, unknown>>;

const idOf = (value: unknown): unknown => (typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : undefined);

/** Bytes (base64 is one byte per character in V8) held by `value` and not by `other`, its newer version. */
function held(value: unknown, other: unknown, seen: Seen): number {
  if (value === other) return 0;
  if (typeof value === 'string') {
    if (value.length < LARGE_STRING) return value.length;
    if (seen.strings.includes(value)) return 0;
    seen.strings.push(value);
    return value.length;
  }
  if (typeof value !== 'object' || value === null) return 0;
  if (Array.isArray(value)) return heldByArray(value, Array.isArray(other) ? other : [], seen);

  const record = value as Fields;
  const newer = (typeof other === 'object' && other !== null ? other : {}) as Fields;
  if (record.positions !== undefined) {
    // Duplicated objects share their mesh.
    if (seen.meshes.has(record)) return 0;
    seen.meshes.add(record);
  }
  let bytes = OBJECT;
  for (const key in record) {
    // A placed asset's mesh is the asset's own, counted under `assets` only.
    if (key === 'mesh' && record.asset !== undefined) continue;
    bytes += PROPERTY + held(record[key], newer[key], seen);
  }
  if (record.modifiers !== undefined) bytes += heldByEvaluation(record, other as Fields | undefined, seen);
  return bytes;
}

/** The evaluated modifier stack stays cached as long as the object it was computed for. */
function heldByEvaluation(object: Fields, newer: Fields | undefined, seen: Seen): number {
  const evaluated: PolyMesh | undefined = unsharedEvaluation(object as unknown as SceneObject, newer as unknown as SceneObject | undefined);
  return evaluated && evaluated !== object.mesh ? held(evaluated, undefined, seen) : 0;
}

function heldByArray(array: readonly unknown[], newer: readonly unknown[], seen: Seen): number {
  // A changed array of numbers is a copy of its own as a whole.
  if (typeof array[0] === 'number') return ARRAY + NUMBER * array.length;
  let bytes = ARRAY + SLOT * array.length;
  let byId: Map<unknown, unknown> | undefined;
  for (let i = 0; i < array.length; i++) {
    const item = array[i];
    let match = newer[i];
    if (item === match) continue;
    // Items with ids (layers, instances) are still found after one before them was added or removed.
    const id = idOf(item);
    if (id !== undefined && id !== idOf(match)) {
      byId ??= new Map(newer.map((entry) => [idOf(entry), entry]));
      match = byId.get(id);
    }
    bytes += held(item, match, seen);
  }
  return bytes;
}

/**
 * The objects record by way of `order`, which lists every object: enumerating the keys of a record with a
 * hundred thousand entries takes several times as long as looking them up.
 */
function heldByObjects(state: DocState, newer: DocState): number {
  if (state.objects === newer.objects) return 0;
  const seen = unseen();
  let bytes = OBJECT + PROPERTY * state.order.length;
  for (const id of state.order) {
    const object = state.objects[id];
    const match = newer.objects[id];
    if (object !== match) bytes += held(object, match, seen);
  }
  return bytes;
}

/** Bytes that `state` holds and `newer`, the state next to it on the way to the current one, does not. */
export function retainedBytes(state: DocState, newer: DocState): number {
  return state === newer ? 0 : heldByObjects(state, newer) + heldByRest(state, newer);
}

/** Everything but the objects: the walk is given the same record on both sides for those. */
function heldByRest(state: DocState, newer: DocState): number {
  return held(state, { ...newer, objects: state.objects }, unseen());
}

const unseen = (): Seen => ({ meshes: new Set(), strings: [] });

/** A result per pair of objects, forgotten with either of them. */
function remembered<K extends object>(known: WeakMap<K, WeakMap<K, number>>, key: K, other: K, compute: () => number): number {
  let byOther = known.get(key);
  if (!byOther) known.set(key, (byOther = new WeakMap()));
  let value = byOther.get(other);
  if (value === undefined) byOther.set(other, (value = compute()));
  return value;
}

/** Per state, by the state it was compared with: that changes with undo and selection. */
const measured = new WeakMap<DocState, WeakMap<DocState, number>>();
/**
 * The costly part again by the objects records: an update of a linked library file makes every state of the
 * history anew, but keeps their objects.
 */
const measuredObjects = new WeakMap<DocState['objects'], WeakMap<DocState['objects'], number>>();

function cost(state: DocState, newer: DocState): number {
  return remembered(measured, state, newer, () => remembered(measuredObjects, state.objects, newer.objects, () => heldByObjects(state, newer)) + heldByRest(state, newer));
}

/** The document without its undo history, for keeping a closed one around: the history would not come back. */
export function withoutHistory(doc: Doc): Doc {
  return { ...doc, savedState: undefined, past: [], future: [], pastSteps: [], futureSteps: [] };
}

/**
 * The history of a document after a change from `before` to the state `current`: `before.state` becomes the
 * newest undo step, and the oldest steps go once there are more than `maxSteps` or they hold more than the
 * budget. Only here: undo and redo move between the states that are there and never drop one.
 */
export function pushHistory(before: Doc, current: DocState, maxSteps: number): Pick<Doc, 'past' | 'pastSteps' | 'future' | 'futureSteps'> {
  const past = [...before.past, before.state];
  const steps = [...before.pastSteps, before.step];
  const limit = Math.max(0, past.length - maxSteps);
  let start = past.length;
  let bytes = 0;
  for (let newer = current; start > limit; newer = past[--start]) {
    bytes += cost(past[start - 1], newer);
    if (bytes > historyLimits.bytes && past.length - start >= MIN_STEPS) break;
  }
  return { past: past.slice(start), pastSteps: steps.slice(Math.max(0, steps.length - (past.length - start))), future: [], futureSteps: [] };
}
