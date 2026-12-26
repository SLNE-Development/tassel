import { Aperture, Box, Clapperboard, LayoutGrid, Paintbrush, Search, View, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { useApp } from '../app/store';
import { workspaces, type Workspace } from '../core/types';
import { workspaceAvailable } from '../core/workspace';
import { useT } from '../i18n';
import { dispatch, runAction } from './actions';
import { useShortcutLabel } from './useShortcutLabel';
import { useDocFormat, useIsMinecraft } from './format';
import { MenuBar } from './MenuBar';
import { Tip } from './Tip';
import { topBarLevel, type TopBarLevel, type TopBarWidths } from './topBarLayout';
import { dragWindow, WindowControls } from './WindowControls';

/** The facets of the Lowpo mark (240 x 240 space): [points, colour]. */
const markFacets: readonly (readonly [string, string])[] = [
  ['82.4,199.3 82.4,90.4 12.5,124.3', '#18ab9c'],
  ['82.4,199.3 82.4,90.4 181.0,146.5', '#149083'],
  ['82.4,199.3 68.0,201.2 172.0,215.0', '#0e645b'],
  ['82.4,199.3 68.0,201.2 12.5,124.3', '#0e645b'],
  ['82.4,199.3 172.0,215.0 181.0,146.5', '#0e645b'],
  ['82.4,90.4 68.0,25.0 172.0,38.8', '#55c8bd'],
  ['82.4,90.4 68.0,25.0 12.5,124.3', '#4fc6ba'],
  ['82.4,90.4 172.0,38.8 181.0,146.5', '#19b3a3'],
  ['172.0,215.0 227.5,115.7 181.0,146.5', '#0e645b'],
  ['172.0,38.8 227.5,115.7 181.0,146.5', '#0e685f'],
];

/** The Lowpo mark: a low-poly sphere. Decorative, the name next to it is the label. */
function Mark() {
  return (
    <svg width="18" height="18" viewBox="0 0 240 240" aria-hidden strokeWidth="1">
      {markFacets.map(([points, colour]) => (
        <polygon key={points} points={points} fill={colour} stroke={colour} />
      ))}
    </svg>
  );
}

const workspaceIcons: Record<Workspace, LucideIcon> = { modeling: Box, uv: LayoutGrid, paint: Paintbrush, display: View, animation: Clapperboard, render: Aperture };

/** The work areas, centred in the bar: with names, or (`icons`, when the bar is narrow) as icons whose names are tooltip and label. */
function WorkAreas({ icons }: { icons: boolean }) {
  const workspace = useApp((s) => s.workspace);
  const t = useT();
  // Minecraft documents paint pixel art in the paint workspace; only they have the display workspace, only free documents animation and render.
  const minecraft = useIsMinecraft();
  const shown = workspaces.filter((w) => workspaceAvailable(w, minecraft ? 'minecraft_java' : 'free'));
  return (
    <div role="radiogroup" aria-label={t.topBar.workspace} className="flex shrink-0 items-center gap-1">
      {shown.map((w) => {
        const active = w === workspace;
        const Icon = workspaceIcons[w];
        const button = (
          <button
            key={w}
            role="radio"
            aria-checked={active}
            aria-label={t.workspaces[w]}
            className={`flex h-7 items-center justify-center rounded-md text-[calc(12.5px*var(--font-scale))] ${icons ? 'min-w-7 px-1.5' : 'px-3.5'} ${
              active ? 'bg-raised font-semibold text-text' : 'text-dim hover:bg-raised/60 hover:text-text'
            }`}
            onClick={() => void dispatch('app.set_workspace', { workspace: w })}
          >
            {icons ? <Icon size={15} strokeWidth={1.75} /> : t.workspaces[w]}
          </button>
        );
        return icons ? (
          <Tip key={w} label={t.workspaces[w]}>
            {button}
          </Tip>
        ) : (
          button
        );
      })}
    </div>
  );
}

/** The command search: opens the command palette. An icon only when the bar is narrow. */
function SearchButton({ icon }: { icon: boolean }) {
  const t = useT();
  const label = t.workbench.shell.searchCommands;
  const key = useShortcutLabel('palette.open');
  const button = (
    <button
      aria-label={label}
      className={`flex h-7 shrink-0 items-center rounded-md bg-raised text-dim hover:text-text ${icon ? 'min-w-7 justify-center px-1.5' : 'gap-2 px-3'}`}
      onClick={() => void runAction('palette.open')}
    >
      <Search size={15} strokeWidth={1.75} className="shrink-0" />
      {!icon && (
        <>
          <span className="text-[calc(12.5px*var(--font-scale))] whitespace-nowrap">{label}</span>
          {key && <span className="text-[calc(12.5px*var(--font-scale))] whitespace-nowrap text-text">{key}</span>}
        </>
      )}
    </button>
  );
  return icon ? <Tip label={label} shortcut={key}>{button}</Tip> : button;
}

/** Width of an element in CSS px (not scaled by a CSS zoom of the interface). */
const widthOf = (element: HTMLElement | null): number => element?.offsetWidth ?? 0;

/**
 * The widths of the bar's parts the way they would be shown. The parts shown in full are measured every
 * time; the others keep what was measured while they were shown in full (a change of language, font,
 * density or document format starts over with everything in full, see `TopBar`). The collapsed forms are
 * squares of the control height.
 */
type Natural = Partial<Pick<TopBarWidths, 'brand' | 'menus' | 'areas' | 'search'>>;

export function TopBar() {
  const t = useT();
  const [level, setLevel] = useState<TopBarLevel>(0);
  const [, resized] = useReducer((n: number) => n + 1, 0);
  const content = useRef<HTMLDivElement>(null);
  const brand = useRef<HTMLDivElement>(null);
  const menus = useRef<HTMLDivElement>(null);
  const areas = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLDivElement>(null);
  const natural = useRef<Natural>({});
  const measuredFor = useRef('');
  // What changes the natural width of a part: the language, the text size, the density and the format (which menus exist).
  const format = useDocFormat();
  const look = useApp((s) => `${s.preferences.language}|${s.preferences.fontScale}|${s.preferences.density}|${s.preferences.densityPadding}|${s.preferences.rowHeight}|${s.preferences.fontFamily}|${s.preferences.fontName}|${s.preferences.uiScale}`);
  const searchKey = useShortcutLabel('palette.open');
  const key = `${look}|${format}|${searchKey}`;

  // Measures before painting, so a narrow window never shows a bar that is too wide for a moment.
  useLayoutEffect(() => {
    if (measuredFor.current !== key) {
      // Start over with everything in full, and measure on the next pass.
      measuredFor.current = key;
      natural.current = {};
      if (level !== 0) {
        setLevel(0);
        return;
      }
    }
    const known = natural.current;
    if (level < 1 && search.current) known.search = widthOf(search.current);
    if (level < 2 && areas.current) known.areas = widthOf(areas.current);
    if (level < 3 && menus.current) known.menus = widthOf(menus.current);
    if (brand.current) known.brand = widthOf(brand.current);
    const bar = content.current;
    if (!bar || known.search === undefined || known.areas === undefined || known.menus === undefined || known.brand === undefined) return;
    // The collapsed forms are squares of the height of a control; the height of the search button is that.
    const square = search.current?.firstElementChild instanceof HTMLElement ? search.current.firstElementChild.offsetHeight : 28;
    const style = getComputedStyle(bar);
    const padding = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
    const gap = Number.parseFloat(style.columnGap) || 0;
    const widths: TopBarWidths = {
      brand: known.brand,
      menus: known.menus,
      menuButton: square,
      areas: known.areas,
      areaIcons: areaIconsWidth(areas.current, square),
      search: known.search,
      searchIcon: square,
      // Padding, the gaps between the three cells, and room to grab the window by.
      spacing: padding + gap * 2 + 32,
      leftGap: brand.current?.parentElement ? Number.parseFloat(getComputedStyle(brand.current.parentElement).columnGap) || 0 : 0,
    };
    const next = topBarLevel(widths, bar.clientWidth);
    if (next !== level) setLevel(next);
  });

  // The bar's own width changes with the window, the interface scale and the panel gap.
  useEffect(() => {
    const bar = content.current;
    if (!bar) return;
    // A font that arrives after the first paint changes every width: measure again from the full form.
    const remeasure = () => {
      measuredFor.current = '';
      resized();
    };
    void document.fonts?.ready.then(remeasure);
    document.fonts?.addEventListener?.('loadingdone', remeasure);
    const cleanup = () => document.fonts?.removeEventListener?.('loadingdone', remeasure);
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', resized);
      return () => {
        cleanup();
        window.removeEventListener('resize', resized);
      };
    }
    // The bar itself, and its parts: a part can change its width without the bar rendering (the active work
    // area turns semibold).
    const observer = new ResizeObserver(() => resized());
    for (const element of [bar, brand.current, menus.current, areas.current, search.current]) if (element) observer.observe(element);
    return () => {
      cleanup();
      observer.disconnect();
    };
  }, []);

  return (
    <header className="flex h-[max(40px,calc(var(--row-h)+12px))] shrink-0 items-center bg-ink" onMouseDown={dragWindow}>
      {/* Clips what does not fit, so the window buttons never leave the screen. Its own spacing stays off --pad-scale. */}
      <div ref={content} data-topbar-content className="grid h-full min-w-0 flex-1 grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)] items-center gap-x-[8px] overflow-hidden pr-[8px] pl-[12px]">
        <div className="flex min-w-0 items-center gap-[8px] justify-self-start">
          <div ref={brand} className="flex shrink-0 items-center gap-[8px] pr-[4px]">
            <Mark />
            <span className="font-display text-[calc(14px*var(--font-scale))] font-semibold tracking-[0.01em]">Lowpo</span>
          </div>
          <div ref={menus} className="shrink-0">
            <MenuBar collapsed={level >= 3} />
          </div>
        </div>
        <div ref={areas} className="shrink-0">
          <WorkAreas icons={level >= 2} />
        </div>
        <div ref={search} className="flex shrink-0 items-center justify-end justify-self-end">
          <SearchButton icon={level >= 1} />
        </div>
      </div>
      <WindowControls />
    </header>
  );
}

/** What the work areas take as icons: one square each, with the gaps between them. */
function areaIconsWidth(areas: HTMLElement | null, square: number): number {
  const group = areas?.firstElementChild;
  const count = group?.childElementCount ?? 0;
  const gap = group instanceof HTMLElement ? Number.parseFloat(getComputedStyle(group).columnGap) || 0 : 0;
  return count * square + Math.max(0, count - 1) * gap;
}
