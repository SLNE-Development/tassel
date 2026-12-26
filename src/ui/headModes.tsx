import { Box } from 'lucide-react';
import type { ReactNode } from 'react';
import { selectDocState, useApp } from '../app/store';
import { elementModes, type ElementMode } from '../core/types';
import type { Dictionary } from '../i18n';
import { runAction, shortcutLabel } from './actions';
import { useKeymapChanges } from './useShortcutLabel';

// The modes of the viewport head's mode switch, as a list: a mode that other work adds (a rig or pose mode
// that excludes edit mode, say) is one entry in `headModes`, with the state it needs added to `HeadModeContext`.

/** What the modes decide on. */
export interface HeadModeContext {
  /** The element mode while in edit mode, else undefined. */
  elementMode: ElementMode | undefined;
  /** There is an active object, so that it can be edited. */
  hasActive: boolean;
}

export interface HeadMode {
  id: string;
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
  label: (t) => t.workbench.head.mode[mode],
  tip: (t, c) => (c.hasActive || editing(c) ? t.elements[mode].title : t.modeSwitch.selectFirst),
  // In edit mode its own key; from object mode the key that enters edit mode.
  shortcut: (c) => shortcutLabel(editing(c) ? `element.${mode}` : 'mode.toggle'),
  icon: ({ size }) => <ElementIcon mode={mode} size={size} />,
  active: (c) => c.elementMode === mode,
  blocked: (c) => !c.hasActive && !editing(c),
  run: (c) => editWith(mode, c),
});

/** Object mode first, then the edit mode with each of its element modes. */
export const headModes: readonly HeadMode[] = [
  {
    id: 'object',
    label: (t) => t.workbench.head.mode.object,
    tip: (t) => t.modeSwitch.objectTip,
    shortcut: (c) => (editing(c) ? shortcutLabel('mode.toggle') : undefined),
    icon: ({ size }) => <Box size={size} strokeWidth={1.75} />,
    active: (c) => !editing(c),
    run: async (c) => {
      if (editing(c)) await runAction('mode.object');
    },
  },
  ...elementModes.map(elementMode),
];

/** The context of the modes, from the document on screen. */
export function useHeadModeContext(): HeadModeContext {
  const mode = useApp((s) => selectDocState(s).edit?.elementMode);
  const hasActive = useApp((s) => selectDocState(s).activeId !== null);
  // The tooltips of the modes name their keys.
  useKeymapChanges();
  return { elementMode: mode, hasActive };
}

/** The mode that is on, for the menu button's label. */
export const activeMode = (context: HeadModeContext): HeadMode => headModes.find((mode) => mode.active(context)) ?? headModes[0];
