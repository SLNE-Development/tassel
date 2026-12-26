// The clip bar of the timeline: the clips of the document as tabs, buttons for new, duplicate, rename, delete and loop,
// the root motion menu and the blend preview. Everything goes through the clip.* commands (clipActions.ts).
import { Menu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import { Anchor, Blend, Check, ChevronDown, Copy, Ellipsis, Pencil, Play, Plus, Repeat, Square, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { usePlayback } from '../../app/playback';
import { selectDocState, useApp } from '../../app/store';
import { useT } from '../../i18n';
import { runAction, shortcutLabel } from '../actions';
import { PickMenu } from '../controls';
import { useIsMinecraft } from '../format';
import { itemClass, popupClass } from '../menu';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';
import { clipBarLevel, clipBarShape, type ClipBarLevel, type ClipBarWidths } from './clipBarLayout';
import { MAX_BLEND_SECONDS, clipRows, defaultBlendTarget, type ClipRow } from './clipBarLogic';
import { activateClip, previewBlend, renameClip, stopPreview, toggleLoop, toggleRootMotion, toggleRootObject, useClipBar } from './clipActions';

const buttonClass = (active = false) =>
  `flex h-7 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 text-[calc(12.5px*var(--font-scale))] disabled:pointer-events-none disabled:text-faint/50 ${
    active ? 'bg-raised text-accent' : 'text-dim hover:bg-raised hover:text-text'
  }`;

/** A bar button; `action` binds it to a UI action (tooltip with its shortcut, behaviour from the action). */
function BarButton({ label, icon: Icon, action, onClick, active, disabled }: { label: string; icon: LucideIcon; action?: string; onClick?: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <Tip label={label} shortcut={action ? shortcutLabel(action) : undefined} side="top">
      <button aria-label={label} aria-pressed={active} disabled={disabled} className={buttonClass(active)} onClick={onClick ?? (() => void runAction(action!))}>
        <Icon size={15} strokeWidth={1.75} />
      </button>
    </Tip>
  );
}

const Divider = () => <div aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line-strong" />;

/** The name of a clip while it is renamed: Enter or leaving the field commits, Escape reverts. */
function NameField({ name, onDone, onRename }: { name: string; onDone(): void; onRename(name: string): void }) {
  const t = useT().clips;
  const reverting = useRef(false);
  return (
    <input
      autoFocus
      aria-label={t.renameField}
      defaultValue={name}
      spellCheck={false}
      className="h-7 w-32 min-w-0 rounded-md bg-ink px-1.5 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-accent outline-none ring-inset"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        if (!reverting.current) onRename(e.currentTarget.value);
        reverting.current = false;
        onDone();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        reverting.current = e.key === 'Escape';
        e.currentTarget.blur();
      }}
    />
  );
}

/** Root motion of the active clip: remove it from the export, and which object is the root. */
function RootMotionMenu({ remove, hasRoot, rootName }: { remove: boolean; hasRoot: boolean; rootName: string | null }) {
  const t = useT().clips;
  return (
    <Menu.Root>
      <Tip label={t.rootMotion} side="top">
        <Menu.Trigger aria-label={t.rootMotion} className={`${buttonClass(remove)} data-[popup-open]:bg-raised data-[popup-open]:text-text`}>
          <Anchor size={15} strokeWidth={1.75} />
        </Menu.Trigger>
      </Tip>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={6} className="z-50 outline-none">
          <Menu.Popup className={popupClass}>
            <Menu.CheckboxItem checked={remove} closeOnClick className={itemClass} onClick={() => void toggleRootMotion()}>
              <span className="flex w-4 shrink-0 justify-center">
                <Menu.CheckboxItemIndicator>
                  <Check size={14} strokeWidth={2.25} />
                </Menu.CheckboxItemIndicator>
              </span>
              <span>{t.removeRootMotion}</span>
            </Menu.CheckboxItem>
            <Menu.Item className={itemClass} onClick={() => void toggleRootObject()}>
              <span className="flex w-4 shrink-0 justify-center" />
              <span>{t.setRoot}</span>
            </Menu.Item>
            <p className="px-2 py-1 text-[calc(12px*var(--font-scale))] text-faint">{hasRoot && rootName ? t.rootIs(rootName) : t.noRoot}</p>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The blend preview: the clip to fade into, the length, start and stop. */
function BlendControl({ ids }: { ids: readonly ClipRow[] }) {
  const t = useT().clips;
  const { blendTo, blendSeconds } = useClipBar();
  const running = usePlayback((s) => s.blend !== null);
  const others = ids.filter((r) => !r.active);
  const target = others.find((r) => r.id === blendTo) ?? defaultBlendTarget(ids);
  return (
    <div role="group" aria-label={t.blend} className="flex items-center gap-1.5">
      <Blend size={14} strokeWidth={1.75} className="shrink-0 text-faint" aria-hidden />
      <div className="w-[calc(8.5rem*var(--font-scale))]">
        <PickMenu label={t.blendTo} value={target?.id ?? null} options={others.map((r) => ({ value: r.id, title: r.name }))} placeholder={t.blendNone} onChange={(id) => useClipBar.setState({ blendTo: id })} />
      </div>
      <div className="w-[8.5rem]">
        <ScrubField wide label={t.blendSeconds} ariaLabel={t.blendSeconds} color="var(--dim)" value={blendSeconds} step={0.01} min={0} max={MAX_BLEND_SECONDS} onCommit={(value) => useClipBar.setState({ blendSeconds: value })} />
      </div>
      {running ? (
        <BarButton label={t.blendStop} icon={Square} onClick={stopPreview} active />
      ) : (
        <BarButton label={t.blendStart} icon={Play} action="clip.blend_preview" disabled={others.length === 0} onClick={() => void previewBlend(target?.id)} />
      )}
    </div>
  );
}

const bar = 'flex items-center gap-x-1';

function EditButtons({ canDelete }: { canDelete: boolean }) {
  const t = useT().clips;
  return (
    <div className={bar}>
      <BarButton label={t.actions.duplicate} icon={Copy} action="clip.duplicate" />
      <BarButton label={t.actions.rename} icon={Pencil} action="clip.rename" />
      <BarButton label={t.actions.delete} icon={Trash2} action="clip.delete" disabled={!canDelete} />
    </div>
  );
}

function ModeButtons({ loop, remove, rootName }: { loop: boolean; remove: boolean; rootName: string | null }) {
  const t = useT().clips;
  return (
    <div className={bar}>
      <BarButton label={t.loop} icon={Repeat} onClick={() => void toggleLoop()} active={loop} />
      <RootMotionMenu remove={remove} hasRoot={rootName !== null} rootName={rootName} />
    </div>
  );
}

/** A popover button for what has left the line (the measured collapse, clipBarLayout.ts); `ghost` is a plain box for measuring. */
function MoreMenu({ label, icon, ghost, closeWhen, children }: { label: string; icon: LucideIcon; ghost?: boolean; closeWhen?: unknown; children?: ReactNode }) {
  const Icon = icon;
  const [open, setOpen] = useState(false);
  // Closed when `closeWhen` changes (a rename starts in the line, which the popover would cover).
  useEffect(() => setOpen(false), [closeWhen]);
  const className = `${buttonClass()} w-auto gap-0.5 data-[popup-open]:bg-raised data-[popup-open]:text-text`;
  const face = (
    <>
      <Icon size={15} strokeWidth={1.75} />
      <ChevronDown size={11} strokeWidth={2} className="shrink-0 opacity-70" />
    </>
  );
  if (ghost) return <span className={className}>{face}</span>;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip label={label} side="top">
        <Popover.Trigger aria-label={label} className={className}>
          {face}
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={6} className="z-50 outline-none">
          <Popover.Popup aria-label={label} className={`${popupClass} flex max-h-[var(--available-height)] flex-col gap-2 overflow-y-auto p-2.5`}>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The blend preview as plain boxes, for measuring (same sizes as `BlendControl`). */
function BlendGhost() {
  return (
    <div className="flex items-center gap-1.5">
      <span className="size-3.5 shrink-0" />
      <div className="w-[calc(8.5rem*var(--font-scale))]" />
      <div className="w-[8.5rem]" />
      <span className={buttonClass()}>
        <Play size={15} strokeWidth={1.75} />
      </span>
    </div>
  );
}

function measureBar(ghosts: HTMLElement, gap: number): ClipBarWidths {
  const width = (name: string) => ghosts.querySelector<HTMLElement>(`[data-ghost="${name}"]`)?.offsetWidth ?? 0;
  return { tabs: MIN_TABS, add: width('add'), edits: width('edits'), modes: width('modes'), blend: width('blend'), menu: width('menu'), divider: width('divider'), gap };
}

/** The least the clip tabs are given before parts of the bar make room (a tab or two; they scroll beyond that). */
const MIN_TABS = 140;

export function ClipBar() {
  const t = useT().clips;
  const more = useT().timeline.more;
  const minecraft = useIsMinecraft();
  const state = useApp(selectDocState);
  const fallbackLoop = usePlayback((s) => s.loop);
  const renaming = useClipBar((s) => s.renaming);
  const rows = useMemo(() => clipRows(state, fallbackLoop), [state.animation, state.clips, fallbackLoop]); // eslint-disable-line react-hooks/exhaustive-deps
  const [level, setLevel] = useState<ClipBarLevel>(0);
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  const box = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const activeId = rows.find((r) => r.active)?.id;

  // The tabs scroll where they do not fit: the active clip is kept in view.
  useEffect(() => {
    tabs.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeId, level]);

  // Measured before painting, every time the bar renders (a language, font or density change renders it too).
  useLayoutEffect(() => {
    const container = box.current;
    const hidden = ghosts.current;
    if (!container || !hidden) return;
    const style = getComputedStyle(container);
    const available = container.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
    const next = clipBarLevel(measureBar(hidden, Number.parseFloat(style.columnGap) || 0), available);
    if (next !== level) setLevel(next);
  });

  useEffect(() => {
    const container = box.current;
    if (!container) return;
    // The font arrives after the first paint and changes every width.
    void document.fonts?.ready.then(remeasure);
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', remeasure);
      return () => window.removeEventListener('resize', remeasure);
    }
    const observer = new ResizeObserver(remeasure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [minecraft]);

  if (minecraft) return null;
  const shape = clipBarShape(level);
  const active = rows.find((r) => r.active);
  const rootObject = state.rootObject ? state.objects[state.rootObject] : undefined;
  const edits = <EditButtons canDelete={rows.length >= 2} />;
  const modes = <ModeButtons loop={active?.loop ?? false} remove={state.animation?.clip?.rootMotion === 'remove'} rootName={rootObject?.name ?? null} />;
  return (
    <div ref={box} role="group" aria-label={t.title} data-clipbar-level={level} className="relative flex min-h-9 shrink-0 items-center gap-x-1 overflow-hidden border-b border-line px-1.5 py-1">
      <div ref={tabs} role="tablist" aria-label={t.list} className="no-scrollbar flex min-w-0 shrink items-center gap-0.5 overflow-x-auto">
        {rows.map((row) =>
          renaming === row.id ? (
            <NameField key={row.id} name={row.name} onDone={() => useClipBar.setState({ renaming: null })} onRename={(name) => void renameClip(row.id, name)} />
          ) : (
            <button
              key={row.id}
              role="tab"
              aria-selected={row.active}
              title={t.renameHint}
              className={`flex h-7 max-w-40 shrink-0 items-center gap-1 rounded-md px-2 text-[calc(12.5px*var(--font-scale))] ${row.active ? 'bg-raised text-accent' : 'text-dim hover:bg-raised hover:text-text'}`}
              onClick={() => void activateClip(row.id)}
              onDoubleClick={() => useClipBar.setState({ renaming: row.id })}
            >
              <span className="truncate">{row.name}</span>
              {row.loop && <Repeat size={11} strokeWidth={2} aria-label={t.looping} className="shrink-0 text-faint" />}
            </button>
          ),
        )}
      </div>
      <BarButton label={t.actions.new} icon={Plus} action="clip.new" />
      {shape.edits && edits}
      {shape.modes && (
        <>
          <Divider />
          {modes}
        </>
      )}
      {shape.blend && (
        <>
          <Divider />
          <BlendControl ids={rows} />
        </>
      )}
      {shape.menu && (
        // What has left the line, in the same forms as in it.
        <div className="ml-auto flex shrink-0 items-center">
          <MoreMenu label={shape.edits ? t.blend : more} icon={shape.edits ? Blend : Ellipsis} closeWhen={renaming}>
            {!shape.edits && (
              <div className="flex items-center gap-1">
                {edits}
                <Divider />
                {modes}
              </div>
            )}
            <BlendControl ids={rows} />
          </MoreMenu>
        </div>
      )}
      {/* The parts in every form, invisible, to measure what each takes. */}
      <div ref={ghosts} aria-hidden inert className="invisible absolute top-0 left-0 -z-10 flex flex-col items-start">
        <div data-ghost="add" className="w-max">
          <span className={buttonClass()}>
            <Plus size={15} strokeWidth={1.75} />
          </span>
        </div>
        <div data-ghost="edits" className="w-max">
          <EditButtons canDelete />
        </div>
        <div data-ghost="modes" className="w-max">
          <ModeButtons loop={false} remove={false} rootName={null} />
        </div>
        <div data-ghost="blend" className="w-max">
          <BlendGhost />
        </div>
        <div data-ghost="menu" className="w-max">
          <MoreMenu ghost label="" icon={Ellipsis} />
        </div>
        <div data-ghost="divider" className="w-max">
          <Divider />
        </div>
      </div>
    </div>
  );
}
