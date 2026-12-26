// The hold actions: shortcuts that work for as long as the key is down (see holds.ts). They are listed and
// rebindable like every action, but run nothing from the palette or on a key press: the key down starts them,
// the key up ends them.
import { MINECRAFT_ONLY } from '../../core/formats';
import type { Dictionary } from '../../i18n';
import type { Action } from '../actions';
import { pixelEditorControl } from '../pixel/pixelEditorControl';
import { holdFlag } from './holds';

type Text = (t: Dictionary) => string;
type Define = (action: Omit<Action, 'title' | 'group'> & { title: Text; group: 'paint' | 'view' }) => Action;

/** Ids of the holds the editors and the viewport read. */
export const HOLD_PIXEL_PAN = 'hold.pixel_pan';
export const HOLD_SNAP_FINE = 'hold.snap_fine';
export const HOLD_SNAP_FINER = 'hold.snap_finer';

/**
 * The finer steps of snapping (a quarter with `snap_fine`, a tenth with `snap_finer`), in Minecraft documents and
 * in the UV rectangle of a cuboid face. In a free document Ctrl, the second hold, INVERTS snapping for as long
 * as it is held (see viewport/snapping.ts): it snaps when snapping is off and frees the gizmo when it is on.
 */
export const holdActions = (action: Define): Action[] => [
  action({ id: HOLD_PIXEL_PAN, title: (t) => t.shortcuts.keyActions.pixelPan, group: 'paint', keys: [' '], formats: MINECRAFT_ONLY, hold: holdFlag(HOLD_PIXEL_PAN), hidden: true, available: () => !!pixelEditorControl()?.hovered(), run: () => undefined }),
  action({ id: HOLD_SNAP_FINE, title: (t) => t.shortcuts.keyActions.snapFine, group: 'view', keys: ['Shift'], hold: holdFlag(HOLD_SNAP_FINE), hidden: true, run: () => undefined }),
  action({ id: HOLD_SNAP_FINER, title: (t) => t.shortcuts.keyActions.snapFiner, group: 'view', keys: ['Ctrl'], hold: holdFlag(HOLD_SNAP_FINER), hidden: true, run: () => undefined }),
];
