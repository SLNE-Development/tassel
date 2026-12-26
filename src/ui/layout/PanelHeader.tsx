import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// A docked panel does not draw its own title: the tab strip of its group does. What a panel used to put
// on the right of its header (buttons, a count, a language switch) goes through `PanelHeader` into the
// right end of that strip.

/**
 * The element at the right end of the strip of the group the panel is shown in. `null` while the group
 * has not mounted it yet; `undefined` outside a dock.
 */
export const PanelHeaderSlot = createContext<HTMLElement | null | undefined>(undefined);

/**
 * Renders `children` into the right end of the tab strip of the group this panel is docked in. Outside a
 * dock (the panel on its own, in a test) it renders them in place, as a small row on the right.
 * Keep it compact: icon buttons, a count, a small switch. The accessible name of the panel stays on its
 * own section (`aria-label`).
 */
export function PanelHeader({ children }: { children: ReactNode }) {
  const slot = useContext(PanelHeaderSlot);
  if (slot === undefined) return <div className="flex shrink-0 items-center justify-end gap-0.5 px-1.5 py-0.5">{children}</div>;
  return slot ? createPortal(children, slot) : null;
}
