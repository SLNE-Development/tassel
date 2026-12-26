import { Menu } from '@base-ui/react/menu';
import { ChevronsDownUp, ChevronsUpDown, PanelBottom, PanelLeft, PanelRight, X } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentType, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useApp } from '../../app/store';
import { useT } from '../../i18n';
import { shortcutLabel } from '../actions';
import { useKeymapChanges } from '../useShortcutLabel';
import { useKeymap } from '../keymap';
import { useDocFormat } from '../format';
import { itemClass, popupClass } from '../menu';
import { dropAt, type ColumnBox, type DockGeometry, type Drop, type GroupBox } from './dropZones';
import { PanelErrorBoundary } from '../ErrorFallbacks';
import { closePanel, measureShell, movePanel, openPanel, setCollapsed, freezeForResize, setBottomHeight, setColumnWidth, updateLayout, useLayout, type ShellSize } from './layoutStore';
import * as model from './model';
import type { ColumnSide, DockColumn, DockGroup } from './model';
import { PanelHeaderSlot } from './PanelHeader';
import { isShown, usePanelRegistry, type PanelContext, type PanelDef } from './registry';
import { collapsedTabs, sameFlags, tabRoom } from './tabStripLayout';

// The two sidebars and the zone under the centre: their columns and groups, the tabs of a group, the
// dividers that resize them, and dragging panels by their header to dock them elsewhere.

const { MIN_CENTRE_WIDTH } = model;
/** Pointer travel (screen px) before pressing a header becomes a drag. */
const DRAG_THRESHOLD = 5;
const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

interface DragState {
  panelId: string;
  title: string;
  x: number;
  y: number;
  /** Screen px per CSS px (a CSS zoom of the interface in a plain browser). */
  zoom: number;
  drop: Drop | null;
}

interface DockUi {
  drag: DragState | null;
  menu: { panelId: string; groupId: string; x: number; y: number } | null;
}

export const useDockUi = create<DockUi>(() => ({ drag: null, menu: null }));

/** What decides which panels have something to show right now. */
export function usePanelContext(): PanelContext {
  const format = useDocFormat();
  const workspace = useApp((s) => s.workspace);
  return useMemo(() => ({ format, workspace }), [format, workspace]);
}

/** Screen px per layout px of an element (1 unless the interface is zoomed with CSS). */
const zoomOf = (element: HTMLElement) => element.getBoundingClientRect().width / (element.offsetWidth || 1) || 1;

const centreElement = () => document.querySelector<HTMLElement>('[data-dock-centre]');

// ---- dragging panels -----------------------------------------------------------------------------

function measure(): DockGeometry {
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };
  const layout = useLayout.getState().layout;
  const groups: GroupBox[] = [...document.querySelectorAll<HTMLElement>('[data-dock-group]')].map((el) => ({
    id: el.dataset.dockGroup!,
    columnId: el.dataset.dockColumnId!,
    rect: box(el),
  }));
  const columns: ColumnBox[] = [...document.querySelectorAll<HTMLElement>('[data-dock-column]')].map((el) => ({
    id: el.dataset.dockColumn!,
    side: el.dataset.dockSide as ColumnSide,
    index: Number(el.dataset.dockIndex),
    rect: box(el),
  }));
  const views = document.querySelector('[data-dock-views]');
  const bottom = document.querySelector('[data-dock-bottom]');
  return {
    groups,
    columns,
    centre: views ? box(views) : { left: 0, top: 0, width: 0, height: 0 },
    columnCount: { left: layout.left.length, right: layout.right.length },
    bottom: bottom ? box(bottom) : undefined,
    bottomCount: layout.bottom.groups.length,
  };
}

/** Starts watching a press on a tab strip or tab; past a few pixels it becomes a drag that docks the panel where it is dropped. */
function pressPanel(event: ReactPointerEvent, panelId: string, title: string, handle: HTMLElement): void {
  if (event.button !== 0) return;
  const startX = event.clientX;
  const startY = event.clientY;
  const zoom = zoomOf(handle);
  let dragging = false;

  const move = (e: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
      dragging = true;
      document.documentElement.classList.add('dock-dragging');
    }
    let drop = dropAt(e.clientX, e.clientY, measure());
    if (drop && model.isNoopMove(useLayout.getState().layout, panelId, drop.target)) drop = null;
    useDockUi.setState({ drag: { panelId, title, x: e.clientX, y: e.clientY, zoom, drop } });
  };
  const finish = (commit: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
    document.documentElement.classList.remove('dock-dragging');
    const drop = useDockUi.getState().drag?.drop;
    useDockUi.setState({ drag: null });
    if (commit && dragging && drop) movePanel(panelId, drop.target);
  };
  const up = () => finish(true);
  const cancel = () => finish(false);
  const key = (e: globalThis.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    finish(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
}

/** The drop highlight and the label that follows the pointer while a panel is dragged. */
export function DockOverlay() {
  const drag = useDockUi((s) => s.drag);
  if (!drag) return null;
  const z = drag.zoom;
  const h = drag.drop?.highlight;
  return createPortal(
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[60]">
      {h && (
        <div
          className="absolute rounded-md bg-accent/15 ring-2 ring-accent ring-inset transition-[left,top,width,height] duration-75"
          style={{ left: h.left / z, top: h.top / z, width: h.width / z, height: h.height / z }}
        />
      )}
      <div
        className="absolute rounded-md border border-line-strong bg-overlay px-2 py-1 text-[calc(12px*var(--font-scale))] font-semibold text-text shadow-pop"
        style={{ left: drag.x / z + 12, top: drag.y / z + 10 }}
      >
        {drag.title}
      </div>
    </div>,
    document.body,
  );
}

// ---- panel menu ----------------------------------------------------------------------------------

/** The context menu of a tab strip or tab: collapse, move to a sidebar or to the bottom, close. */
export function DockMenu() {
  const menu = useDockUi((s) => s.menu);
  const layout = useLayout((s) => s.layout);
  const t = useT();
  const at = menu ? model.locatePanel(layout, menu.panelId) : null;
  const close = () => useDockUi.setState({ menu: null });
  const anchor = useMemo(() => {
    const x = menu?.x ?? 0;
    const y = menu?.y ?? 0;
    return { getBoundingClientRect: () => DOMRect.fromRect({ x, y, width: 0, height: 0 }) };
  }, [menu]);
  const item = (key: string, Icon: typeof X, title: string, run: () => void, disabled = false) => (
    <Menu.Item key={key} className={itemClass} disabled={disabled} onClick={run}>
      <span className="flex w-4 shrink-0 justify-center">
        <Icon size={15} strokeWidth={1.75} />
      </span>
      <span>{title}</span>
    </Menu.Item>
  );
  return (
    <Menu.Root open={!!menu && !!at} onOpenChange={(open) => !open && close()}>
      <Menu.Portal>
        <Menu.Positioner anchor={anchor} side="bottom" align="start" sideOffset={2} className="z-50 outline-none">
          <Menu.Popup className={popupClass}>
            {menu && at && (
              <>
                {item('collapse', at.group.collapsed ? ChevronsUpDown : ChevronsDownUp, at.group.collapsed ? t.layout.expand : t.layout.collapse, () =>
                  setCollapsed(at.group.id, !at.group.collapsed),
                )}
                {item('left', PanelLeft, t.layout.moveLeft, () => movePanel(menu.panelId, { kind: 'column', side: 'left', index: layout.left.length }), at.side === 'left' && at.column.groups.length === 1 && at.group.panels.length === 1)}
                {item('right', PanelRight, t.layout.moveRight, () => movePanel(menu.panelId, { kind: 'column', side: 'right', index: 0 }), at.side === 'right' && at.column.groups.length === 1 && at.group.panels.length === 1)}
                {item('bottom', PanelBottom, t.layout.moveBottom, () => movePanel(menu.panelId, toBottomEnd(layout)), model.isNoopMove(layout, menu.panelId, toBottomEnd(layout)))}
                <Menu.Separator className="mx-1 my-1 h-px bg-line-strong" />
                {item('close', X, t.layout.closePanel, () => closePanel(menu.panelId))}
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

const toBottomEnd = (layout: model.DockLayout) => ({ kind: 'bottom', index: layout.bottom.groups.length }) as const;

const openMenu = (event: ReactMouseEvent, panelId: string, groupId: string) => {
  event.preventDefault();
  event.stopPropagation();
  useDockUi.setState({ menu: { panelId, groupId, x: event.clientX, y: event.clientY } });
};

// ---- dividers ------------------------------------------------------------------------------------

/**
 * Follows a divider drag, with its cursor on the whole window, until the pointer is let go or the divider
 * itself goes away (its panels closed, hidden or moved meanwhile).
 */
function useDividerDrag() {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return (handle: HTMLElement, cursor: 'dock-resizing-x' | 'dock-resizing-y', move: (e: PointerEvent) => void) => {
    stop.current?.();
    const end = () => {
      stop.current = null;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      document.documentElement.classList.remove(cursor);
    };
    stop.current = end;
    document.documentElement.classList.add(cursor);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };
}

function separatorKeys(event: KeyboardEvent, decrease: string, increase: string): number {
  const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
  if (event.key === decrease) return -step;
  if (event.key === increase) return step;
  return 0;
}

/** Resizes a column from its edge towards the centre. */
function ColumnHandle({
  column,
  width: shownWidth,
  shownWidths,
  side,
  defs,
}: {
  column: DockColumn;
  width: number;
  /** The widths on screen of all columns. */
  shownWidths: ReadonlyMap<string, number>;
  side: ColumnSide;
  defs: readonly PanelDef[];
}) {
  const t = useT();
  const drag = useDividerDrag();
  const sign = side === 'left' ? 1 : -1;
  // Dragging starts from the width on screen (which may be narrower than the stored one) and stores the result.
  /** The widest the column can get without squeezing the centre below its minimum (never less than it is now: narrowing always works). */
  const maxWidth = () => {
    const centre = centreElement();
    return centre ? Math.max(shownWidth, shownWidth + centre.offsetWidth - MIN_CENTRE_WIDTH) : model.MAX_COLUMN_WIDTH;
  };
  // While the columns are fitted, the others keep larger stored widths than they show; resizing one would
  // re-spread that overflow and undo part of the change. So an actual resize first stores what is on screen
  // for the narrowed columns (see `freezeForResize`); a plain click stores nothing.
  const resize = (width: number) => {
    const limit = maxWidth();
    const value = model.resizeRequest(Math.min(limit, width), column.width, limit);
    if (value === column.width) return;
    freezeForResize(shownWidths, column.id);
    setColumnWidth(column.id, value);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = shownWidth;
    const limit = maxWidth();
    const zoom = zoomOf(handle.parentElement!);
    const stored = column.width;
    // The first move that stores something starts the resize; a click, or a pull past the limit, leaves the layout alone.
    let frozen = false;
    const gesture = model.createResizeGesture(startX, startWidth, sign, zoom, limit, {
      onFirstMove: () => {},
      onWidth: (width) => {
        const value = model.resizeRequest(width, stored, limit);
        if (!frozen && value === stored) return;
        if (!frozen) freezeForResize(shownWidths, column.id);
        frozen = true;
        setColumnWidth(column.id, value);
      },
    });
    drag(handle, 'dock-resizing-x', (e) => gesture(e.clientX));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Arrow keys move the divider in their direction, whichever side the column is on.
    const step = separatorKeys(event, 'ArrowLeft', 'ArrowRight') * sign;
    if (step) resize(shownWidth + step);
    else if (event.key === 'Home') resize(model.MIN_COLUMN_WIDTH);
    else if (event.key === 'End') resize(model.MAX_COLUMN_WIDTH);
    else if (event.key === 'Enter') resize(model.defaultColumnWidth(column, defs));
    else return;
    event.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t.layout.resizeColumn}
      aria-valuenow={shownWidth}
      aria-valuemin={model.MIN_COLUMN_WIDTH}
      aria-valuemax={model.MAX_COLUMN_WIDTH}
      tabIndex={0}
      title={t.layout.resizeHint}
      // In the middle of the gap between this column and what is next to it.
      style={{ [side === 'left' ? 'right' : 'left']: 'calc(var(--panel-gap) / -2 - 4px)' }}
      className="group absolute inset-y-0 z-30 flex w-2 cursor-col-resize touch-none justify-center outline-none"
      onPointerDown={onPointerDown}
      onDoubleClick={() => resize(model.defaultColumnWidth(column, defs))}
      onKeyDown={onKeyDown}
    >
      <div className="h-full w-0 group-hover:w-0.5 group-hover:bg-accent group-focus-visible:w-0.5 group-focus-visible:bg-accent group-active:w-0.5 group-active:bg-accent" />
    </div>
  );
}

/** The border between two groups of a column (drags their heights) or of the bottom zone (their widths). */
function GroupDivider({ column, above, below, defs }: { column: Pick<DockColumn, 'id'>; above: DockGroup; below: DockGroup; defs: readonly PanelDef[] }) {
  const t = useT();
  const drag = useDividerDrag();
  const across = column.id === model.BOTTOM_ID;
  // Side by side, a collapsed group keeps its width.
  const fixed = !across && (above.collapsed || below.collapsed);
  const sizes = (handle: HTMLElement) => {
    const size = (el: Element | null) => (across ? (el as HTMLElement).offsetWidth : (el as HTMLElement).offsetHeight);
    const first = size(handle.previousElementSibling);
    return { first, total: first + size(handle.nextElementSibling) };
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || fixed) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const position = (e: { clientX: number; clientY: number }) => (across ? e.clientX : e.clientY);
    const from = position(event);
    const start = sizes(handle);
    const zoom = zoomOf(handle.parentElement!);
    drag(handle, across ? 'dock-resizing-x' : 'dock-resizing-y', (e) =>
      updateLayout((l) => model.resizeGroupPair(l, above.id, below.id, start.first + (position(e) - from) / zoom, start.total)),
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (fixed) return;
    const step = across ? separatorKeys(event, 'ArrowLeft', 'ArrowRight') : separatorKeys(event, 'ArrowUp', 'ArrowDown');
    if (step) {
      const { first, total } = sizes(event.currentTarget);
      updateLayout((l) => model.resizeGroupPair(l, above.id, below.id, first + step, total));
    } else if (event.key === 'Enter') updateLayout((l) => model.resetGroupWeights(l, column.id, defs));
    else return;
    event.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-orientation={across ? 'vertical' : 'horizontal'}
      aria-label={across ? t.layout.resizeWidths : t.layout.resizeGroups}
      tabIndex={fixed ? -1 : 0}
      title={fixed ? undefined : t.layout.resizeHint}
      // The divider is the gap between the two surfaces (the hit area is never thinner than 8 px).
      style={across ? { width: 'var(--panel-gap)' } : { height: 'var(--panel-gap)' }}
      className={`group relative z-20 shrink-0 outline-none ${fixed ? '' : across ? 'cursor-col-resize' : 'cursor-row-resize'}`}
      onPointerDown={onPointerDown}
      onDoubleClick={() => !fixed && updateLayout((l) => model.resetGroupWeights(l, column.id, defs))}
      onKeyDown={onKeyDown}
    >
      <div className={`absolute touch-none ${across ? 'inset-y-0 left-1/2 w-[max(100%,8px)] -translate-x-1/2' : 'inset-x-0 top-1/2 h-[max(100%,8px)] -translate-y-1/2'}`} />
      <div
        className={`absolute rounded-full group-hover:bg-accent group-focus-visible:bg-accent group-active:bg-accent ${
          across
            ? 'inset-y-0 left-1/2 w-0 -translate-x-1/2 group-hover:w-0.5 group-focus-visible:w-0.5 group-active:w-0.5'
            : 'inset-x-0 top-1/2 h-0 -translate-y-1/2 group-hover:h-0.5 group-focus-visible:h-0.5 group-active:h-0.5'
        }`}
      />
    </div>
  );
}

// ---- groups --------------------------------------------------------------------------------------

/**
 * The strip on top of every group, also with a single panel: the tabs on the left, then what the panel in
 * front puts there through `PanelHeader` (the `slot`) on the right. Its tabs and its empty part are what
 * drags a panel to dock it elsewhere; a double click collapses the group, a right click opens the panel menu.
 */
function TabStrip({ group, panels, active, onSlot }: { group: DockGroup; panels: readonly PanelDef[]; active: PanelDef; onSlot: (element: HTMLElement | null) => void }) {
  const t = useT();
  // The close tooltips name the keys of the panels.
  useKeymapChanges();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null;
    if (next !== null) {
      const panel = panels[(next + panels.length) % panels.length];
      openPanel(panel.id);
      (event.currentTarget.parentElement?.children[(next + panels.length) % panels.length] as HTMLElement | undefined)?.focus();
    } else if (event.key === 'Delete') closePanel(panels[index].id);
    else return;
    event.preventDefault();
  };
  const context = usePanelContext();
  const activeTitle = active.title(t, context);
  // The close tooltips name the panels' shortcuts: render again when the keys or the preset change.
  useKeymap((s) => s.overrides);
  useKeymap((s) => s.preset);
  const slot = useRef<HTMLElement | null>(null);
  // Where the tabs do not all fit, the one in front is scrolled into view (switching the work area can bring a tab that is out of sight to the front).
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector?.<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active.id, panels.length]);
  // Where the names do not all fit, the tabs behind the one in front show their icon only (tabStripLayout.ts).
  // Measured on ghost copies of every tab, before painting, whenever the strip renders and when it or the slot changes size.
  const strip = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const [iconOnly, setIconOnly] = useState<boolean[]>([]);
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  const activeIndex = panels.findIndex((p) => p.id === active.id);
  useLayoutEffect(() => {
    const container = strip.current;
    const hidden = ghosts.current;
    // (Not measurable in the test DOM.)
    if (!container || !hidden || typeof getComputedStyle !== 'function') return;
    const width = (name: string) => hidden.querySelector<HTMLElement>(`[data-ghost="${name}"]`)?.offsetWidth ?? 0;
    const style = getComputedStyle(container);
    const gaps = 2 * (Number.parseFloat(style.columnGap) || 0);
    const padding = tabs.current ? Number.parseFloat(getComputedStyle(tabs.current).paddingLeft) || 0 : 0;
    const room = tabRoom(container.clientWidth, slot.current?.offsetWidth ?? 0, gaps, padding);
    const next = collapsedTabs({ full: panels.map((_, i) => width(`full-${i}`)), icon: panels.map((_, i) => width(`icon-${i}`)) }, activeIndex, room);
    setIconOnly((now) => (sameFlags(now, next) ? now : next));
  });
  useEffect(() => {
    const container = strip.current;
    if (!container) return;
    // The font arrives after the first paint and changes every width.
    void document.fonts?.ready.then(remeasure);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(remeasure);
    observer.observe(container);
    if (slot.current) observer.observe(slot.current);
    return () => observer.disconnect();
  }, []);
  // Controls in the slot are not React children of the strip, so their right click is caught on the element: it opens the panel menu, as the old header did.
  useEffect(() => {
    const element = slot.current;
    if (!element?.addEventListener) return;
    const open = (event: MouseEvent) => {
      event.preventDefault();
      useDockUi.setState({ menu: { panelId: active.id, groupId: group.id, x: event.clientX, y: event.clientY } });
    };
    element.addEventListener('contextmenu', open);
    return () => element.removeEventListener('contextmenu', open);
  }, [active.id, group.id]);
  return (
    <div
      ref={strip}
      data-dock-strip
      // A container: what a panel puts into the slot can go compact by the room of the strip (container queries).
      className="@container relative flex h-[calc(var(--row-h)+6px)] shrink-0 items-stretch gap-1 bg-raised"
      // (What a panel renders into the slot is a portal: its events reach React parents of the panel, not these.)
      onDoubleClick={() => setCollapsed(group.id, !group.collapsed)}
      onContextMenu={(e) => openMenu(e, active.id, group.id)}
    >
      <div ref={tabs} role="tablist" aria-label={t.layout.tabs} className="no-scrollbar flex min-w-0 shrink items-stretch overflow-x-auto pl-1">
        {panels.map((panel, index) => {
          const selected = panel.id === active.id;
          const Icon = panel.icon;
          const title = panel.title(t, context);
          const compact = !selected && (iconOnly[index] ?? false);
          return (
            <div
              key={panel.id}
              role="tab"
              aria-selected={selected}
              aria-label={compact ? title : undefined}
              tabIndex={selected ? 0 : -1}
              title={title}
              aria-keyshortcuts="Delete"
              className={`group/tab flex min-w-0 shrink-0 cursor-default items-center gap-1.5 text-[calc(12px*var(--font-scale))] outline-none select-none focus-visible:bg-line focus-visible:ring-1 focus-visible:ring-accent focus-visible:ring-inset ${
                compact ? 'px-2' : 'pr-1 pl-2.5'
              } ${selected ? 'font-semibold text-text shadow-[inset_0_-2px_0_var(--accent)]' : 'text-dim hover:text-text'}`}
              onPointerDown={(e) => {
                openPanel(panel.id);
                pressPanel(e, panel.id, title, e.currentTarget);
              }}
              onContextMenu={(e) => openMenu(e, panel.id, group.id)}
              onKeyDown={(e) => onKeyDown(e, index)}
            >
              <Icon size={13} strokeWidth={1.75} className="shrink-0" />
              {/* A tab that gave up its name keeps its icon and the tooltip; it closes with Delete or its menu. */}
              {!compact && <span className="truncate">{title}</span>}
              {!compact && (
                <button
                  type="button"
                  aria-label={t.layout.closeNamed(title)}
                  // Closing from the keyboard: Delete on the focused tab; the shortcut that toggles the panel is named here.
                  title={closeTitle(t.layout.closeNamed(title), panel.shortcutAction)}
                  tabIndex={-1}
                  className="flex size-4.5 shrink-0 items-center justify-center rounded text-faint opacity-0 group-hover/tab:opacity-100 group-focus-visible/tab:opacity-100 hover:bg-line-strong hover:text-text focus-visible:opacity-100"
                  // A press on it is no start of a drag of the tab.
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => closePanel(panel.id)}
                >
                  <X size={12} strokeWidth={2} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {/* Every tab in both forms, invisible, to measure what each takes. */}
      <div ref={ghosts} aria-hidden inert className="invisible absolute top-0 left-0 -z-10 flex flex-col items-start">
        {panels.map((panel, index) => {
          const Icon = panel.icon;
          const text = 'flex w-max items-center gap-1.5 text-[calc(12px*var(--font-scale))]';
          return (
            <div key={panel.id}>
              <span data-ghost={`full-${index}`} className={`${text} pr-1 pl-2.5 font-semibold`}>
                <Icon size={13} strokeWidth={1.75} className="shrink-0" />
                <span>{panel.title(t, context)}</span>
                <span className="size-4.5 shrink-0" />
              </span>
              <span data-ghost={`icon-${index}`} className={`${text} px-2`}>
                <Icon size={13} strokeWidth={1.75} className="shrink-0" />
              </span>
            </div>
          );
        })}
      </div>
      {/* The empty part of the strip drags the panel in front. */}
      <div data-dock-filler className="min-w-0 flex-1" onPointerDown={(e) => pressPanel(e, active.id, activeTitle, e.currentTarget)} />
      <div
        ref={(element) => {
          slot.current = element;
          onSlot(element);
        }}
        data-dock-slot
        className={`shrink-0 items-center gap-0.5 pr-1.5 ${group.collapsed ? 'hidden' : 'flex'}`}
      />
    </div>
  );
}

/** The tooltip of a tab's close button: its name, and the key that toggles the panel, if it has one. */
function closeTitle(name: string, shortcutAction: string | undefined): string {
  const key = shortcutAction ? shortcutLabel(shortcutAction) : undefined;
  return key ? `${name} (${key})` : name;
}

/** A panel's content. Memoised: the dock re-renders on every size step, the panels only for their own state. */
const PanelContent = memo(function PanelContent({ component: Component }: { component: ComponentType }) {
  return <Component />;
});

function GroupView({ group, column, visible, scale }: { group: DockGroup; column: Pick<DockColumn, 'id'>; visible: readonly PanelDef[]; scale: number }) {
  const t = useT();
  const context = usePanelContext();
  const active = visible.find((p) => p.id === group.active) ?? visible[0];
  const title = active.title(t, context);
  const bottom = column.id === model.BOTTOM_ID;
  // Where the panel in front puts its extra header controls (see PanelHeader).
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <div
      data-dock-group={group.id}
      data-surface
      data-dock-column-id={column.id}
      // A surface of its own: panel colour, rounded, its content clipped.
      className={`flex min-h-0 flex-col overflow-hidden rounded-md bg-panel ${bottom ? 'min-w-40' : 'min-w-0'}`}
      // Side by side at the bottom, a collapsed group keeps its share of the width.
      style={{ flex: group.collapsed && !bottom ? '0 0 auto' : `${group.weight * scale} 1 0px` }}
    >
      <TabStrip group={group} panels={visible} active={active} onSlot={setSlot} />
      <div
        data-dock-panel={active.id}
        // At the bottom a panel made for a tall column scrolls as a whole rather than lose its lower parts. A collapsed group shows its strip only.
        className={`dock-panel flex min-h-0 min-w-0 flex-1 flex-col ${bottom ? 'overflow-auto' : ''} ${group.collapsed ? 'hidden' : ''}`}
      >
        <PanelHeaderSlot.Provider value={slot}>
          <PanelErrorBoundary key={active.id} title={title} onClose={() => closePanel(active.id)}>
            <PanelContent component={active.component} />
          </PanelErrorBoundary>
        </PanelHeaderSlot.Provider>
      </div>
    </div>
  );
}

// ---- sidebars ------------------------------------------------------------------------------------

/** The columns of one side that have something to show now, with their visible groups. */
const shownGroups = (groups: readonly DockGroup[], byId: ReadonlyMap<string, PanelDef>, context: PanelContext) =>
  groups
    .map((group) => ({ group, visible: group.panels.map((id) => byId.get(id)).filter((d): d is PanelDef => isShown(d, context)) }))
    .filter((g) => g.visible.length > 0);

function shownColumns(columns: readonly DockColumn[], byId: ReadonlyMap<string, PanelDef>, context: PanelContext) {
  return columns
    .map((column, index) => ({ column, index, groups: shownGroups(column.groups, byId, context) }))
    .filter((c) => c.groups.length > 0);
}

/** The shell (tool rail, sidebars, centre) in CSS px: its width (0 until measured), the rail beside the columns and the gap. Set by `DockFit`. */
const useShellSize = create<ShellSize>(() => ({ width: 0, rail: 0, gap: 0 }));

/**
 * The widths the columns are shown with: the stored (preferred) widths, narrowed to what the shell leaves
 * room for. Recomputed whenever the shell resizes or columns appear or disappear (layout, format, workspace),
 * so nothing narrowed is ever written back and the columns widen again with the window.
 */
function useDisplayWidths(): ReadonlyMap<string, number> {
  const layout = useLayout((s) => s.layout);
  const defs = usePanelRegistry((s) => s.panels);
  const context = usePanelContext();
  const shell = useShellSize();
  return useMemo(() => {
    const byId = new Map(defs.map((d) => [d.id, d]));
    const shown = new Set([...shownColumns(layout.left, byId, context), ...shownColumns(layout.right, byId, context)].map((c) => c.column.id));
    return model.fittedWidths(layout, { max: shell.width > 0 ? model.budgetMax(shell.width, shell, shown.size) : Infinity, shown });
  }, [layout, defs, context, shell]);
}

/** One sidebar: its columns, left to right, with what they show in the current workspace and format. */
export function DockSide({ side }: { side: ColumnSide }) {
  const columns = useLayout((s) => s.layout[side]);
  const defs = usePanelRegistry((s) => s.panels);
  const context = usePanelContext();
  const widths = useDisplayWidths();
  const t = useT();
  const byId = useMemo(() => new Map(defs.map((d) => [d.id, d])), [defs]);
  const shown = shownColumns(columns, byId, context);
  // Nothing to show: no element, so that no gap is left where the sidebar would be.
  if (shown.length === 0) return null;
  return (
    <div aria-label={side === 'left' ? t.layout.leftSidebar : t.layout.rightSidebar} role="complementary" className="flex min-h-0 min-w-0 gap-(--panel-gap)">
      {shown.map(({ column, index, groups }) => {
        // Weights of the groups on screen add up to at least 1, whatever was stored or is hidden right now.
        const scale = model.weightScale(groups.map((g) => g.group));
        const width = widths.get(column.id) ?? column.width;
        return (
        <div
          key={column.id}
          data-dock-column={column.id}
          data-dock-side={side}
          data-dock-index={index}
          // The surfaces are the groups; the column itself is only their stack.
          className="relative flex min-h-0 shrink-0 flex-col"
          style={{ width }}
        >
          {groups.map(({ group, visible }, i) => (
            <GroupSlot key={group.id} column={column} group={group} visible={visible} scale={scale} previous={i > 0 ? groups[i - 1].group : null} defs={defs} />
          ))}
          <ColumnHandle column={column} width={width} shownWidths={widths} side={side} defs={defs} />
        </div>
        );
      })}
    </div>
  );
}

function GroupSlot({
  column,
  group,
  visible,
  scale,
  previous,
  defs,
}: {
  column: Pick<DockColumn, 'id'>;
  group: DockGroup;
  visible: readonly PanelDef[];
  scale: number;
  previous: DockGroup | null;
  defs: readonly PanelDef[];
}) {
  return (
    <>
      {previous && <GroupDivider column={column} above={previous} below={group} defs={defs} />}
      <GroupView group={group} column={column} visible={visible} scale={scale} />
    </>
  );
}

// ---- bottom zone ---------------------------------------------------------------------------------

/** The CSS twin of `model.shownBottomHeight`, against the height of the centre. */
const BOTTOM_MAX_HEIGHT = `max(0px, min(${model.MAX_BOTTOM_SHARE * 100}%, calc(100% - ${model.MIN_VIEWS_HEIGHT}px - var(--row-h) - 6px - var(--panel-gap))))`;

/** What the centre spends on its tab strip and the gap above the bottom zone (the `reserved` of `shownBottomHeight`). */
function reservedInCentre(centre: HTMLElement): number {
  // (Not in the small test DOM.)
  if (typeof centre.querySelector !== 'function' || typeof getComputedStyle === 'undefined') return 0;
  const strip = centre.querySelector<HTMLElement>('[data-doc-strip]')?.offsetHeight ?? 0;
  const gap = Number.parseFloat(getComputedStyle(centre).rowGap) || 0;
  return strip + gap;
}

/** The top edge of the bottom zone: drags its height. */
function BottomHandle({ height }: { height: number }) {
  const t = useT();
  const drag = useDividerDrag();
  const ref = useRef<HTMLDivElement>(null);
  /** The height on screen (which may be less than stored) and the most the centre has room for now. */
  const measure = (handle: HTMLElement) => {
    const zone = handle.parentElement!;
    const shown = zone.offsetHeight;
    return { zone, shown, limit: Math.max(shown, model.shownBottomHeight(model.MAX_BOTTOM_HEIGHT, zone.parentElement!.offsetHeight, reservedInCentre(zone.parentElement!))) };
  };
  // What assistive technology hears: the height on screen and how far it can go in this window.
  const [range, setRange] = useState({ shown: height, limit: model.MAX_BOTTOM_HEIGHT });
  useLayoutEffect(() => {
    const zone = ref.current?.parentElement;
    if (!zone?.parentElement) return;
    const update = () => {
      const { shown, limit } = measure(ref.current!);
      if (Number.isFinite(shown) && Number.isFinite(limit)) setRange((r) => (r.shown === shown && r.limit === limit ? r : { shown, limit }));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(zone);
    observer.observe(zone.parentElement);
    return () => observer.disconnect();
  }, [height]);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const { zone, shown, limit } = measure(handle);
    // Upwards makes it taller; a click without movement stores nothing.
    const gesture = model.createResizeGesture(event.clientY, shown, -1, zoomOf(zone), limit, {
      onFirstMove: () => {},
      onWidth: (wanted) => setBottomHeight(model.resizeRequest(wanted, height, limit)),
    });
    drag(handle, 'dock-resizing-y', (e) => gesture(e.clientY));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { shown, limit } = measure(event.currentTarget);
    const resize = (wanted: number) => setBottomHeight(model.resizeRequest(Math.min(limit, wanted), height, limit));
    const step = separatorKeys(event, 'ArrowDown', 'ArrowUp');
    if (step) resize(shown + step);
    else if (event.key === 'Home') resize(model.MIN_BOTTOM_HEIGHT);
    else if (event.key === 'End') resize(limit);
    else if (event.key === 'Enter') setBottomHeight(model.DEFAULT_BOTTOM_HEIGHT);
    else return;
    event.preventDefault();
  };
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="horizontal"
      aria-label={t.layout.resizeBottom}
      aria-valuenow={range.shown}
      aria-valuemin={Math.min(model.MIN_BOTTOM_HEIGHT, range.shown)}
      aria-valuemax={range.limit}
      tabIndex={0}
      title={t.layout.resizeHint}
      // In the middle of the gap between the views and the zone.
      style={{ top: 'calc(var(--panel-gap) / -2 - 4px)' }}
      className="group absolute inset-x-0 z-30 flex h-2 cursor-row-resize touch-none flex-col justify-center outline-none"
      onPointerDown={onPointerDown}
      onDoubleClick={() => setBottomHeight(model.DEFAULT_BOTTOM_HEIGHT)}
      onKeyDown={onKeyDown}
    >
      <div className="h-0 w-full group-hover:h-0.5 group-hover:bg-accent group-focus-visible:h-0.5 group-focus-visible:bg-accent group-active:h-0.5 group-active:bg-accent" />
    </div>
  );
}

/** The zone under the centre: groups side by side. Gone while none of its panels has something to show. */
export function DockBottom() {
  const bottom = useLayout((s) => s.layout.bottom);
  const defs = usePanelRegistry((s) => s.panels);
  const context = usePanelContext();
  const t = useT();
  const byId = useMemo(() => new Map(defs.map((d) => [d.id, d])), [defs]);
  const groups = shownGroups(bottom.groups, byId, context);
  if (groups.length === 0) return null;
  // With only headers left there is no height to keep or to drag.
  const collapsed = groups.every((g) => g.group.collapsed);
  const scale = model.weightScale(groups.map((g) => ({ ...g.group, collapsed: false })));
  const column = { id: model.BOTTOM_ID };
  return (
    <div
      data-dock-bottom
      role="region"
      aria-label={t.layout.bottomArea}
      // The groups are the surfaces; the gap to the centre above is the centre's own.
      className="relative flex shrink-0 flex-col"
      style={collapsed ? undefined : { height: bottom.height, maxHeight: BOTTOM_MAX_HEIGHT }}
    >
      {!collapsed && <BottomHandle height={bottom.height} />}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-y-hidden">
        {groups.map(({ group, visible }, i) => (
          <GroupSlot key={group.id} column={column} group={group} visible={visible} scale={scale} previous={i > 0 ? groups[i - 1].group : null} defs={defs} />
        ))}
      </div>
    </div>
  );
}

/**
 * Measures the shell the sidebars live in, so they can be shown narrower than their stored width when it is
 * too small (see `useDisplayWidths`). The shell's own width does not depend on the columns, so the
 * observer never feeds back. Renders nothing.
 */
export function DockFit() {
  // The rail is another element when it moves between the side and the top.
  const rail = useApp((s) => s.preferences.toolRail);
  // Layout effect: the first paint already uses the fitted widths.
  useLayoutEffect(() => {
    const update = () => {
      const size = measureShell();
      if (!size) return;
      const now = useShellSize.getState();
      if (now.width !== size.width || now.rail !== size.rail || now.gap !== size.gap) useShellSize.setState(size);
    };
    update();
    // The shell (its padding is the gap) and the rail (its width follows labels, row height, font).
    const watched = document.querySelectorAll<HTMLElement>('[data-dock-shell], [data-dock-rail]');
    if (watched.length === 0) return;
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    watched.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [rail]);
  return null;
}
