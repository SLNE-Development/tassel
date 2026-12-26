import { execute, selectDocState, useApp } from '../../app/store';
import { unwrapMethods, type UnwrapMethod } from '../../core/mesh/uv';
import { getT, type Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { runOp } from '../live';
import { notifyInfo } from '../toast';
import { pointer, useUvUi, uvObject, uvViewMounted } from './uvStore';

type Text = (t: Dictionary) => string;
type Define = (action: Omit<Action, 'title' | 'group'> & { title: Text; group: 'uv' }) => Action;

/** Runs `fn` if there is an object to work on (with UVs, if `needsUvs`); otherwise says what is missing. */
function onObject(needsUvs: boolean, fn: () => unknown) {
  return () => {
    const object = uvObject(selectDocState(useApp.getState()));
    const t = getT();
    if (!object) return notifyInfo(t.uv.noObject, t.uv.noObjectHint);
    if (needsUvs && !object.mesh.uvs) return notifyInfo(t.uv.noUvs(object.name), t.uv.noUvsHint);
    return fn();
  };
}

/** Unwraps with the method's defaults; angle, margin and axis follow in the "Letzte Aktion" panel. */
export const unwrapWith = (method: UnwrapMethod) => onObject(false, () => runOp('uv.unwrap', { method }, (t) => t.uv.unwrap))();

/** The UV actions: toolbar of the UV editor, UV menu, command palette and shortcuts. */
export const uvActions = (action: Define): Action[] => [
  action({
    id: 'uv.unwrap_menu',
    title: (t) => t.uv.unwrap,
    group: 'uv',
    keys: ['U'],
    hidden: true,
    // The shortcut belongs to the UV workspace and to edit mode; elsewhere U stays free.
    run: () => {
      const app = useApp.getState();
      if (app.workspace === 'uv' || selectDocState(app).edit) useUvUi.setState({ unwrapMenuAt: { ...pointer } });
    },
  }),
  ...unwrapMethods.map((method) =>
    action({
      id: `uv.unwrap_${method}`,
      title: (t) => t.uv.unwrapWith(t.uv.methods[method]),
      group: 'uv',
      command: method === 'smart' ? 'uv.unwrap' : undefined,
      run: () => unwrapWith(method),
    }),
  ),
  action({ id: 'uv.pack', title: (t) => t.uv.pack, group: 'uv', command: 'uv.pack', covers: true, run: onObject(true, () => runOp('uv.pack')) }),
  action({
    id: 'uv.seams_from_islands',
    title: (t) => t.uv.seamsFromIslands,
    group: 'uv',
    command: 'uv.seams_from_islands',
    covers: true,
    run: onObject(true, () => runOp('uv.seams_from_islands', undefined, (t) => t.uv.seamsFromIslands)),
  }),
  action({ id: 'uv.rotate_left', title: (t) => t.uv.rotateLeft, group: 'uv', command: 'uv.transform', run: onObject(true, () => runOp('uv.transform', { rotate: 90 }, (t) => t.uv.rotate)) }),
  action({ id: 'uv.rotate_right', title: (t) => t.uv.rotateRight, group: 'uv', run: onObject(true, () => runOp('uv.transform', { rotate: -90 }, (t) => t.uv.rotate)) }),
  action({ id: 'uv.flip_horizontal', title: (t) => t.uv.flipHorizontal, group: 'uv', run: onObject(true, () => execute('uv.transform', { scale: [-1, 1] })) }),
  action({ id: 'uv.flip_vertical', title: (t) => t.uv.flipVertical, group: 'uv', run: onObject(true, () => execute('uv.transform', { scale: [1, -1] })) }),
  action({ id: 'uv.clear', title: (t) => t.uv.clear, group: 'uv', command: 'uv.clear', covers: true, run: onObject(true, () => useUvUi.setState({ clearConfirmOpen: true })) }),
  action({
    id: 'uv.fit',
    title: (t) => t.uv.fit,
    group: 'uv',
    keys: ['Home'],
    hidden: true,
    // Elsewhere Home jumps to the first frame of the animation.
    available: () => useApp.getState().workspace === 'uv',
    run: () => useUvUi.setState((s) => ({ fitRequests: s.fitRequests + 1 })),
  }),
  // The steps of the wheel zoom, for the keyboard; the wheel itself stays with the view.
  ...([1, -1] as const).map((direction) =>
    action({
      id: direction === 1 ? 'uv.zoom_in' : 'uv.zoom_out',
      title: (t) => (direction === 1 ? t.shortcuts.keyActions.uvZoomIn : t.shortcuts.keyActions.uvZoomOut),
      group: 'uv',
      keys: direction === 1 ? ['+', 'NumpadAdd'] : ['-', 'NumpadSubtract'],
      hidden: true,
      // Only where the UV view is on screen (a Minecraft document shows the cuboid UV editor, which has no such zoom).
      available: () => useApp.getState().workspace === 'uv' && uvViewMounted(),
      run: () => useUvUi.setState((s) => ({ zoomRequests: { count: s.zoomRequests.count + 1, direction } })),
    }),
  ),
];
