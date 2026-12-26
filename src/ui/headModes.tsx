import { Box, Bone, PersonStanding } from 'lucide-react';
import type { ReactNode } from 'react';
import { selectDocState, useApp } from '../app/store';
import { elementModes, type ElementMode, type RigMode } from '../core/types';
import type { Dictionary } from '../i18n';
import { runAction, shortcutLabel } from './actions';
import { useKeymapChanges } from './useShortcutLabel';

// The modes of the viewport head's mode switch, as a list: a mode that other work adds is one entry in
// `headModes`, with the state it needs added to `HeadModeContext`. An armature has its own modes (bone
// editing, pose) instead of the element modes of a mesh: the entries say when they are `shown`.

/** What the active object is, for the modes it offers. */
export type HeadObjectKind = 'mesh' | 'armature' | 'empty';

/** What the modes decide on. */
export interface HeadModeContext {
  /** The element mode while in edit mode, else undefined. */
  elementMode: ElementMode | undefined;
  /** There is an active object, so that it can be edited. */
  hasActive: boolean;
  /** Pose mode or bone editing of an armature, while one runs. */
  rigMode?: RigMode;
  /** The active object: an armature has bones to edit and pose, an empty nothing to edit. */
  kind?: HeadObjectKind;
}

export interface HeadMode {
  id: string;
  /** The mode is offered for this object (default: always). */
  shown?: (context: HeadModeContext) => boolean;
  label: (t: Dictionary) => string;
  /** The tooltip; the reason, when `blocked`. */
  tip: (t: Dictionary, context: HeadModeContext) => string;
  /** The key of the action that gets here, shown in the tooltip (not for the mode that is active). */
  shortcut?: (context: HeadModeContext) => string | undefined;
  icon: (props: { size: number }) => ReactNode;
  active: (context: HeadModeContext) => boolean;
  /** The mode cannot be entered now; it stays a button (with the reason as its tooltip) instead of being disabled. */
  blocked?: (context: HeadModeContext) => boolean;
  run: (context: HeadModeContext) => Promise<void>;
}

/** Element-mode glyphs: the same square with its corners, an edge or its face picked out. */
function ElementIcon({ mode, size }: { mode: ElementMode; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor">
      <rect x="3.5" y="3.5" width="9" height="9" strokeWidth="1" opacity={mode === 'face' ? 1 : 0.55} fill={mode === 'face' ? 'currentColor' : 'none'} fillOpacity="0.85" />
      {mode === 'vertex' && [3.5, 12.5].flatMap((x) => [3.5, 12.5].map((y) => <rect key={`${x}-${y}`} x={x - 1.5} y={y - 1.5} width="3" height="3" fill="currentColor" stroke="none" />))}
      {mode === 'edge' && <path d="M3.5 3.5v9" strokeWidth="2.5" strokeLinecap="round" />}
    </svg>
  );
}

const editing = (c: HeadModeContext) => c.elementMode !== undefined;
const onArmature = (c: HeadModeContext) => c.kind === 'armature' || c.rigMode !== undefined;
const onEmpty = (c: HeadModeContext) => c.kind === 'empty' && c.rigMode === undefined;
/** Mesh edit mode or bone editing: what the toggle key leaves. */
const inEditMode = (c: HeadModeContext) => editing(c) || c.rigMode === 'edit';

/** Enters edit mode with an element mode, or switches the element mode when already editing. */
async function editWith(mode: ElementMode, context: HeadModeContext): Promise<void> {
  if (!editing(context)) {
    await runAction('mode.edit');
    // Nothing to edit (the action said so): stay.
    if (!selectDocState(useApp.getState()).edit) return;
  }
  if (selectDocState(useApp.getState()).edit?.elementMode !== mode) await runAction(`element.${mode}`);
}

const elementMode = (mode: ElementMode): HeadMode => ({
  id: mode,
  // The element modes belong to meshes; an armature has its bones and pose instead, an empty shows them as not possible.
  shown: (c) => !onArmature(c),
  label: (t) => t.workbench.head.mode[mode],
  tip: (t, c) => (onEmpty(c) ? t.rig.toasts.emptyNoEdit : c.hasActive || editing(c) ? t.elements[mode].title : t.modeSwitch.selectFirst),
  // In edit mode its own key; from object mode the key that enters edit mode.
  shortcut: (c) => (onEmpty(c) ? undefined : shortcutLabel(editing(c) ? `element.${mode}` : 'mode.toggle')),
  icon: ({ size }) => <ElementIcon mode={mode} size={size} />,
  active: (c) => c.elementMode === mode,
  blocked: (c) => onEmpty(c) || (!c.hasActive && !editing(c)),
  run: (c) => editWith(mode, c),
});

/** Bone editing of the armature, the Edit of an armature: the same action as the mesh's edit mode (Tab). */
const boneEditing: HeadMode = {
  id: 'bones',
  shown: onArmature,
  label: (t) => t.rig.properties.edit,
  tip: (t) => t.rig.editSwitchTip,
  shortcut: () => shortcutLabel('mode.toggle'),
  icon: ({ size }) => <Bone size={size} strokeWidth={1.75} />,
  active: (c) => c.rigMode === 'edit',
  run: async (c) => {
    if (c.rigMode !== 'edit') await runAction('mode.edit');
  },
};

/** Pose mode of the armature (no default key: it can be bound in the keymap). */
const pose: HeadMode = {
  id: 'pose',
  shown: onArmature,
  label: (t) => t.rig.properties.pose,
  tip: (t) => t.rig.actions.poseMode,
  shortcut: () => shortcutLabel('rig.pose_mode'),
  icon: ({ size }) => <PersonStanding size={size} strokeWidth={1.75} />,
  active: (c) => c.rigMode === 'pose',
  run: async (c) => {
    if (c.rigMode !== 'pose') await runAction('rig.pose_mode');
  },
};

/** Object mode first, then edit mode with each of its element modes, or for an armature bone editing and pose mode. */
export const headModes: readonly HeadMode[] = [
  {
    id: 'object',
    label: (t) => t.workbench.head.mode.object,
    tip: (t) => t.modeSwitch.objectTip,
    shortcut: (c) => (inEditMode(c) ? shortcutLabel('mode.toggle') : undefined),
    icon: ({ size }) => <Box size={size} strokeWidth={1.75} />,
    active: (c) => !inEditMode(c) && c.rigMode !== 'pose',
    run: async (c) => {
      if (inEditMode(c) || c.rigMode) await runAction('mode.object');
    },
  },
  ...elementModes.map(elementMode),
  boneEditing,
  pose,
];

/** The modes offered for the active object. */
export const shownModes = (context: HeadModeContext): readonly HeadMode[] => headModes.filter((mode) => mode.shown?.(context) ?? true);

/** The context of the modes, from the document on screen. */
export function useHeadModeContext(): HeadModeContext {
  const mode = useApp((s) => selectDocState(s).edit?.elementMode);
  const hasActive = useApp((s) => selectDocState(s).activeId !== null);
  // The tooltips of the modes name their keys.
  useKeymapChanges();
  const rigMode = useApp((s) => selectDocState(s).rig?.mode);
  const kind = useApp((s): HeadObjectKind => {
    const state = selectDocState(s);
    const object = state.activeId ? state.objects[state.activeId] : undefined;
    return object?.armature ? 'armature' : object?.empty ? 'empty' : 'mesh';
  });
  return { elementMode: mode, hasActive, rigMode, kind };
}

/** The mode that is on, for the menu button's label. */
export const activeMode = (context: HeadModeContext): HeadMode => {
  const shown = shownModes(context);
  return shown.find((mode) => mode.active(context)) ?? shown[0];
};
