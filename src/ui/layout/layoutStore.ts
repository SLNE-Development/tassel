import { create } from 'zustand';
import { useApp } from '../../app/store';
import * as migrate from './migrate';
import * as model from './model';
import type { DockLayout, DropTarget } from './model';
import { getPanel, getPanels, usePanelRegistry, type PanelDef } from './registry';

// The current dock layout (one per work area), the user's named layouts, and their persistence.

export const STORAGE_KEY = 'tessel.layout.v2';
/** Version 1. Read once for the migration, never written: an older version finds its layout there after a rollback. */
export const V1_KEY = 'tessel.layout';
/** Where unreadable version 2 data is set aside before it is overwritten. */
export const BROKEN_KEY = `${STORAGE_KEY}.broken`;
/** The timeline's open flag (app/playback.ts), which decided before the timeline was a panel. */
const TIMELINE_FLAG_KEY = 'tessel.timeline.open';
/** Longest name of a saved layout. */
export const MAX_NAME_LENGTH = 40;

export interface LayoutState {
  /** The layout on screen: that of `area`. */
  layout: DockLayout;
  /** The work area on screen. */
  area: string;
  /** The layouts of the other work areas. An area without an entry uses its default. */
  areas: Record<string, DockLayout>;
  /** Named layouts, by name. */
  saved: Record<string, DockLayout>;
  /** The saved layout last applied or saved (shown as checked in the menu); null after a reset. */
  current: string | null;
  /** The "Layouts" dialog (save, delete). */
  manageOpen: boolean;
}

export interface StoredLayouts {
  version: 2;
  areas: Record<string, DockLayout>;
  saved: Record<string, DockLayout>;
  current: string | null;
}

/** Default layouts nobody has changed. They are not stored, so that a later default reaches them. */
const pristine = new WeakSet<DockLayout>();

function defaultFor(area: string): DockLayout {
  const layout = model.defaultLayout(getPanels(), area);
  pristine.add(layout);
  return layout;
}

/** Every work area's layout that differs from its default, the one on screen included. */
function changedAreas(state: Pick<LayoutState, 'layout' | 'area' | 'areas'>): Record<string, DockLayout> {
  const areas = { ...state.areas };
  delete areas[state.area];
  if (!pristine.has(state.layout)) areas[state.area] = state.layout;
  return areas;
}

/** A layout name as it is stored: trimmed, single spaces, not too long. Empty if nothing is left. */
export const cleanName = (name: string): string => name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parses named entries; `lost` counts what could not be read. */
function parseEntries(raw: unknown, parse: (value: unknown) => DockLayout | null, name: (key: string) => string) {
  const entries: Record<string, DockLayout> = {};
  let lost = 0;
  if (isObject(raw))
    for (const [key, value] of Object.entries(raw)) {
      const layout = parse(value);
      const clean = name(key);
      if (layout && clean) entries[clean] = layout;
      else lost++;
    }
  return { entries, lost };
}

/** Reads what `serializeLayouts` wrote; null when it is not that. `lost` counts entries that were dropped. */
export function parseStoredLayouts(raw: unknown): (StoredLayouts & { lost: number }) | null {
  if (!isObject(raw) || raw.version !== 2 || !isObject(raw.areas)) return null;
  const areas = parseEntries(raw.areas, model.parseLayout, (key) => key);
  const saved = parseEntries(raw.saved, model.parseLayout, cleanName);
  const current = typeof raw.current === 'string' && saved.entries[raw.current] ? raw.current : null;
  return { version: 2, areas: areas.entries, saved: saved.entries, current, lost: areas.lost + saved.lost };
}

export const serializeLayouts = (state: Pick<LayoutState, 'layout' | 'area' | 'areas' | 'saved' | 'current'>): string =>
  JSON.stringify({ version: 2, areas: changedAreas(state), saved: state.saved, current: state.current } satisfies StoredLayouts);

export const useLayout = create<LayoutState>(() => ({
  layout: model.defaultLayout([]),
  area: useApp.getState().workspace,
  areas: {},
  saved: {},
  current: null,
  manageOpen: false,
}));

/** The stored text of a key; null when there is none. */
function readText(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage full or unavailable: the layout still applies for this session.
  }
}

function json(text: string | null): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** The version 2 data, or null. What cannot be read of it is set aside first, since it gets overwritten. */
function readStored(): StoredLayouts | null {
  const text = readText(STORAGE_KEY);
  if (text === null) return null;
  const stored = parseStoredLayouts(json(text));
  if (!stored || stored.lost > 0) write(BROKEN_KEY, text);
  return stored;
}

/** The version 1 data as version 2, or null if there is none. */
function readV1(): StoredLayouts | null {
  const raw = json(readText(V1_KEY));
  if (!isObject(raw)) return null;
  const flagText = readText(TIMELINE_FLAG_KEY);
  const flag = flagText === null ? null : flagText === '1';
  const layout = migrate.parseLayoutV1(raw.layout);
  const saved = parseEntries(raw.saved, migrate.parseLayoutV1, cleanName).entries;
  for (const name of Object.keys(saved)) saved[name] = migrate.migrateSavedV1(saved[name], flag);
  if (!layout && Object.keys(saved).length === 0) return null;
  const areas: Record<string, DockLayout> = {};
  const migrated = layout && migrate.migrateCurrentV1(layout, flag, getPanels());
  if (migrated) for (const area of migrate.V1_AREAS) areas[area] = migrated;
  const current = typeof raw.current === 'string' && saved[raw.current] ? raw.current : null;
  return { version: 2, areas, saved, current };
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSave(): void {
  if (saveTimer !== null) return;
  // Dragging a divider changes the layout on every pointer move; write once it settles.
  saveTimer = setTimeout(flushLayout, 250);
}

/** Writes a change that is still waiting; call before the window goes away. Never throws: it must not stand in the way of quitting. */
export function flushLayout(): void {
  if (saveTimer === null) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    write(STORAGE_KEY, serializeLayouts(useLayout.getState()));
  } catch {
    // The layout is not worth keeping the app open.
  }
}
// ---- operations --------------------------------------------------------------------------------

/** Changes the current layout. */
export function updateLayout(change: (layout: DockLayout) => DockLayout): void {
  const before = useLayout.getState().layout;
  const after = change(before);
  if (after !== before) useLayout.setState({ layout: after });
}

/** The shell the panels live in, as it is rendered now: its width and what it spends on the rail and the gaps (CSS px). */
export interface ShellSize extends model.ShellMetrics {
  width: number;
}

/**
 * Measures the element marked `data-dock-shell`: its width, the gap between its surfaces (the `panelGap`
 * on its padding) and the tool rail, when that sits beside the columns (a rail above them takes no width).
 * Undefined before the shell exists (tests, start-up).
 */
export function measureShell(): ShellSize | undefined {
  if (typeof document === 'undefined') return undefined;
  const shell = document.querySelector<HTMLElement>('[data-dock-shell]');
  if (!shell || shell.offsetWidth <= 0) return undefined;
  const gap = Number.parseFloat(getComputedStyle(shell).paddingLeft) || 0;
  const rail = document.querySelector<HTMLElement>('[data-dock-rail="side"]');
  return { width: shell.offsetWidth, gap, rail: rail?.offsetWidth ?? 0 };
}

/**
 * What the sidebars may take of the window: all of it but the tool rail beside them, the gaps between the
 * surfaces and the centre's minimum. Measured from the rendered shell; undefined before it exists (tests,
 * start-up), then nothing is limited. `gap` is what one more column would cost.
 */
export function measureWidthBudget(): model.WidthBudget | undefined {
  const size = measureShell();
  if (!size) return undefined;
  const shown = new Set([...document.querySelectorAll<HTMLElement>('[data-dock-column]')].map((el) => el.dataset.dockColumn!));
  return { max: model.budgetMax(size.width, size, shown.size), shown, gap: size.gap };
}

export const openPanel = (id: string) => updateLayout((l) => model.openPanel(l, id, getPanel(id), measureWidthBudget()));
export const closePanel = (id: string) => updateLayout((l) => model.closePanel(l, id));
export const togglePanel = (id: string) => updateLayout((l) => model.togglePanel(l, id, getPanel(id), measureWidthBudget()));
export const movePanel = (id: string, target: DropTarget) => updateLayout((l) => model.movePanel(l, id, target, getPanel(id)));
export const setCollapsed = (groupId: string, collapsed: boolean) => updateLayout((l) => model.setCollapsed(l, groupId, collapsed));
export const setBottomHeight = (height: number) => updateLayout((l) => model.setBottomHeight(l, height));
export const setColumnWidth = (columnId: string, width: number) => updateLayout((l) => model.setColumnWidth(l, columnId, width));
export const freezeForResize = (shown: ReadonlyMap<string, number>, columnId: string) => updateLayout((l) => model.freezeForResize(l, shown, columnId));

export const usePanelOpen = (id: string): boolean => useLayout((s) => model.isPanelOpen(s.layout, id));

/** Puts another work area's layout on screen. Bound panels follow it (see `bind`), as after any layout change. */
export function showArea(area: string): void {
  const state = useLayout.getState();
  if (area === state.area) return;
  const areas = changedAreas(state);
  const layout = areas[area] ?? defaultFor(area);
  delete areas[area];
  useLayout.setState({ area, areas, layout });
}

/** Saves the current layout under a name (replacing a layout of that name). */
export function saveLayout(name: string): void {
  const clean = cleanName(name);
  if (!clean) return;
  useLayout.setState((s) => ({ saved: { ...s.saved, [clean]: s.layout }, current: clean }));
}

export function applyLayout(name: string): void {
  const saved = useLayout.getState().saved[name];
  if (!saved) return;
  useLayout.setState((s) => ({ layout: model.reconcile(saved, model.forArea(getPanels(), s.area)), current: name }));
}

export function deleteLayout(name: string): void {
  useLayout.setState((s) => {
    const { [name]: _, ...saved } = s.saved;
    return { saved, current: s.current === name ? null : s.current };
  });
}

/** Back to the default layout of the work area on screen (the saved layouts and other areas stay). */
export function resetLayout(): void {
  useLayout.setState((s) => ({ layout: defaultFor(s.area), current: null }));
}

/** Back to the default layout of every work area (the saved layouts stay). */
export function resetAllLayouts(): void {
  useLayout.setState((s) => ({ layout: defaultFor(s.area), areas: {}, current: null }));
}

/** Replaces the work areas' layouts and the saved layouts (import). What is in them is fitted to the panels there are. */
export function replaceLayouts(stored: Pick<StoredLayouts, 'areas' | 'saved' | 'current'>): void {
  const panels = getPanels();
  const areas = Object.fromEntries(Object.entries(stored.areas).map(([name, entry]) => [name, model.reconcile(entry, model.forArea(panels, name))]));
  const area = useLayout.getState().area;
  const layout = areas[area] ?? defaultFor(area);
  delete areas[area];
  useLayout.setState({ layout, areas, saved: stored.saved, current: stored.current });
}

// ---- start-up ----------------------------------------------------------------------------------

/** Keeps a panel's own open flag (another store) and the layout in step. */
function bind(def: PanelDef): () => void {
  const binding = def.binding!;
  const fromStore = () => {
    const open = binding.isOpen();
    if (open !== model.isPanelOpen(useLayout.getState().layout, def.id)) (open ? openPanel : closePanel)(def.id);
  };
  const unsubscribeStore = binding.subscribe(fromStore);
  const unsubscribeLayout = useLayout.subscribe((s, previous) => {
    if (s.layout === previous.layout) return;
    const open = model.isPanelOpen(s.layout, def.id);
    if (open !== binding.isOpen()) binding.setOpen(open);
  });
  return () => {
    unsubscribeStore();
    unsubscribeLayout();
  };
}

let started = false;

/**
 * Loads the stored layouts (migrating version 1 once, else the default), fits them to the registered panels,
 * and from then on follows the work area, saves every change and places panels registered later. Call once,
 * after the built-in panels are registered.
 */
export function initLayout(): void {
  if (started) return;
  started = true;
  const panels = getPanels();
  const existing = readStored();
  const migrated = existing ? null : readV1();
  const stored = existing ?? migrated;
  const area = useApp.getState().workspace;
  const areas: Record<string, DockLayout> = {};
  for (const [name, entry] of Object.entries(stored?.areas ?? {})) areas[name] = model.reconcile(entry, model.forArea(panels, name));
  const layout = areas[area] ?? defaultFor(area);
  delete areas[area];
  useLayout.setState({ area, layout, areas, saved: stored?.saved ?? {}, current: stored?.current ?? null });

  const bindings = new Map<PanelDef, () => void>();
  const attach = (defs: readonly PanelDef[], firstRun: boolean) => {
    for (const [def, unbind] of bindings)
      if (!defs.includes(def)) {
        unbind();
        bindings.delete(def);
      }
    for (const def of defs) {
      if (!def.binding || bindings.has(def)) continue;
      // Before there was a stored layout the panel's own flag decided (older versions kept it there); after that the layout does.
      const open = def.binding.isOpen();
      if (!stored && firstRun) {
        if (open !== model.isPanelOpen(useLayout.getState().layout, def.id)) (open ? openPanel : closePanel)(def.id);
      } else if (open !== model.isPanelOpen(useLayout.getState().layout, def.id)) def.binding.setOpen(!open);
      bindings.set(def, bind(def));
    }
  };
  attach(panels, true);
  // Those flags knew no work areas: what they changed applies in all of them.
  const fresh = useLayout.getState().layout;
  if (!stored && !pristine.has(fresh)) useLayout.setState({ areas: Object.fromEntries(migrate.V1_AREAS.filter((name) => name !== area).map((name) => [name, fresh])) });
  if (migrated) write(STORAGE_KEY, serializeLayouts(useLayout.getState()));

  usePanelRegistry.subscribe((s, previous) => {
    if (s.panels === previous.panels) return;
    useLayout.setState((state) => ({
      layout: pristine.has(state.layout) ? defaultFor(state.area) : model.reconcile(state.layout, model.forArea(s.panels, state.area)),
      areas: Object.fromEntries(Object.entries(state.areas).map(([name, entry]) => [name, model.reconcile(entry, model.forArea(s.panels, name))])),
    }));
    attach(s.panels, false);
  });
  useApp.subscribe((s, previous) => {
    if (s.workspace !== previous.workspace) showArea(s.workspace);
  });
  useLayout.subscribe((s, previous) => {
    if (s.layout !== previous.layout || s.areas !== previous.areas || s.saved !== previous.saved || s.current !== previous.current) scheduleSave();
  });
  // Reloading or closing the page within the save delay. The desktop window is destroyed without this event (see closeGuard).
  globalThis.window?.addEventListener?.('pagehide', flushLayout);
}
