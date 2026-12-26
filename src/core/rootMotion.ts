// The root object of a document without an armature (`DocState.rootObject`): the object whose horizontal movement
// `rootMotion: 'remove'` of a clip takes out of the export. Its rules in one place: a root that is not an object of the
// document is dropped (after loading, when the object is deleted), Minecraft documents have none. DOM-free, pure.
import { isMinecraftFormat, docFormat } from './formats';
import type { DocState } from './types';

/** The state without a `rootObject` that is not an object of it, or in a Minecraft document (the same state if it holds). */
export function pruneRootObject<S extends Pick<DocState, 'rootObject' | 'objects' | 'format'>>(state: S): S {
  const id = state.rootObject;
  if (id === undefined) return state;
  if (!isMinecraftFormat(docFormat(state)) && Object.hasOwn(state.objects, id)) return state;
  const { rootObject: _dropped, ...rest } = state;
  return rest as S;
}
