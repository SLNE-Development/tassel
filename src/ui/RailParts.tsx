import type { LucideIcon } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';

// The pieces the tool rail (and the rails of the paint workspaces) are made of, so that all of them follow
// the rail's position (beside the panels or above them) and its labels setting.

export interface RailLook {
  /** The rail runs top to bottom (left and right of the panels); otherwise left to right (above them). */
  vertical: boolean;
  /** The name of each tool is shown with its icon. */
  labels: boolean;
  /** The side tooltips and menus open on: away from the rail. */
  side: 'left' | 'right' | 'bottom';
}

export const RailContext = createContext<RailLook>({ vertical: true, labels: false, side: 'right' });
export const useRailLook = () => useContext(RailContext);

/** Class of a rail button: filled with the accent while its tool is active. */
export function railButtonClass(active: boolean, { vertical, labels }: RailLook, outlined = false): string {
  const layout = !labels ? 'justify-center' : vertical ? 'flex-col justify-center gap-0.5 px-1.5 py-1' : 'flex-row justify-center gap-1.5 px-2.5';
  // An outlined button (the one that adds something) shows its edge instead of a fill, and takes the accent when hovered.
  const look = active
    ? 'bg-accent text-accent-ink'
    : outlined
      ? 'border border-line-strong text-text hover:border-accent hover:text-accent'
      : 'text-dim hover:bg-raised hover:text-text';
  return `rail-button ${labels ? 'rail-labelled' : ''} relative flex shrink-0 items-center rounded-md ${layout} ${look}`;
}

/**
 * The icon of a rail button, with the tool's name when labels are on. `fill` defaults to "none" on purpose: passing
 * `fill={undefined}` to a lucide icon replaces its own `fill="none"` with nothing, and the browser fills the shapes black.
 */
export function RailContent({ icon: Icon, label, size = 17, fill = 'none' }:{ icon: LucideIcon; label: string; size?: number; fill?: string }) {
  const { labels, vertical } = useRailLook();
  return (
    <>
      <Icon size={size} strokeWidth={1.75} fill={fill} className="shrink-0" />
      {labels && (
        <span className={`text-[calc(10.5px*var(--font-scale))] leading-tight ${vertical ? 'max-w-26 truncate' : 'whitespace-nowrap'}`}>{label}</span>
      )}
    </>
  );
}

/** A group of rail buttons (a radio group, or a plain group of buttons). */
export function RailGroup({ role = 'group', label, children }: { role?: 'group' | 'radiogroup'; label: string; children: ReactNode }) {
  const { vertical } = useRailLook();
  return (
    <div role={role} aria-label={label} className={`rail-group flex ${vertical ? 'flex-col' : 'flex-row'}`}>
      {children}
    </div>
  );
}

/** The line between two groups. */
export function RailSeparator() {
  const { vertical } = useRailLook();
  return <div aria-hidden className={`shrink-0 self-center bg-line-strong ${vertical ? 'h-px w-5' : 'h-5 w-px'}`} />;
}

/** Takes the room that is left, pushing what follows to the end of the rail. */
export function RailSpacer() {
  return <div className="flex-1" />;
}
