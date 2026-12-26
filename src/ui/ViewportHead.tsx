import { Popover } from '@base-ui/react/popover';
import { Aperture, ChevronDown, Lightbulb, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../app/store';
import { shadings } from '../core/types';
import { shadingActive, shadingSteps, type Renderer, type ShadingChoiceId } from './shadingChoices';
import { useT } from '../i18n';
import { dispatch, runAction, shortcutLabel } from './actions';
import { activeMode, shownModes, useHeadModeContext, type HeadMode, type HeadModeContext } from './headModes';
import { shadingIcons } from './labels';
import { popupClass } from './menu';
import { PreviewOptionsButton } from './preview/PreviewOptions';
import { openRenderDialog } from './render/renderStore';
import { StudioSettingsBody, StudioSettingsButton } from './studio/RendererSwitch';
import { Tip } from './Tip';
import { useKeymapChanges, useShortcutLabel } from './useShortcutLabel';
import { headLevel, type HeadLevel, type HeadWidths } from './viewHeadLayout';

// The head over the 3D view: the mode switch on the left, on the right the shading, the render buttons and the
// preview options. Where the room is short, labels turn into icons and the groups into menu buttons, by the
// measured widths (viewHeadLayout.ts). The same shading choices are offered in the places that show no head.

/** What the head shows: all of it (free document, modelling), without the render buttons (UV), or the shading and preview options only (Minecraft). */
export type HeadVariant = 'full' | 'uv' | 'compact';

type Form = 'labels' | 'icons' | 'menu';

// ---- shading ------------------------------------------------------------------------------------------

interface ShadingChoice {
  id: ShadingChoiceId;
  label: string;
  tip: string;
  shortcut: string | undefined;
  icon: LucideIcon;
  active: boolean;
  run(): void;
}

const studioIcon = Lightbulb;

/**
 * The shadings of the head. Solid, wireframe and material are the editor look (renderer "viewport") with that shading;
 * Studio is the studio renderer, which draws in its own material look whatever the shading is (so the shading that
 * was set stays for when it is left). Without `studio` (UV, Minecraft: the studio renderer shows in modelling only)
 * the three shadings apply as they are.
 */
function useShadingChoices(studio: boolean): ShadingChoice[] {
  const t = useT();
  const shading = useApp((s) => s.shading);
  const renderer: Renderer = useApp((s) => s.renderer ?? 'viewport');
  useKeymapChanges();
  const state = { shading, renderer, studio };
  const choose = async (id: ShadingChoiceId) => {
    // Read when clicked, not when drawn.
    const now = { renderer: useApp.getState().renderer ?? 'viewport', studio };
    for (const step of shadingSteps(id, now)) {
      if (step.kind === 'renderer') await dispatch('view.set_renderer', { renderer: step.renderer });
      else await runAction(`shading.${step.shading}`);
    }
  };
  const choices: ShadingChoice[] = shadings.map((id) => ({
    id,
    label: t.shadings[id],
    tip: t.actions.shading(t.shadings[id]),
    shortcut: shortcutLabel('shading.cycle'),
    icon: shadingIcons[id],
    active: shadingActive(id, state),
    run: () => void choose(id),
  }));
  if (studio) {
    choices.push({
      id: 'studio',
      label: t.workbench.head.studio,
      tip: t.studioRender.rendererTips.studio,
      shortcut: undefined,
      icon: studioIcon,
      active: shadingActive('studio', state),
      run: () => void choose('studio'),
    });
  }
  return choices;
}

// ---- parts ----------------------------------------------------------------------------------------------

const pill = 'pointer-events-auto flex shrink-0 items-center gap-px rounded-md bg-panel p-[3px]';
const segment = (active: boolean, form: Form) =>
  `flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-item text-[calc(12.5px*var(--font-scale))] whitespace-nowrap ${form === 'icons' ? 'min-w-7 px-1.5' : 'px-3'} ${
    active ? 'bg-raised text-text' : 'text-dim hover:bg-raised/60 hover:text-text'
  }`;
const iconSize = 15;

/** A button of a pill, with a tooltip; `ghost` draws it as a plain box for measuring. */
function Segment({
  ghost,
  form,
  active,
  blocked,
  label,
  tip,
  shortcut,
  icon,
  onClick,
}: {
  ghost: boolean;
  form: Form;
  active: boolean;
  blocked?: boolean;
  label: string;
  tip: string;
  shortcut?: string;
  icon: ReactNode;
  onClick(): void;
}) {
  const content = form === 'icons' ? icon : label;
  if (ghost) return <span className={segment(active, form)}>{content}</span>;
  return (
    <Tip label={tip} shortcut={active ? undefined : shortcut}>
      <button
        role="radio"
        aria-checked={active}
        // Not `disabled`, so that the tooltip can still say why.
        aria-disabled={blocked || undefined}
        aria-label={label}
        className={`${segment(active, form)} ${blocked ? 'cursor-default text-faint hover:bg-transparent hover:text-faint' : ''}`}
        onClick={() => !blocked && onClick()}
      >
        {content}
      </button>
    </Tip>
  );
}

/** One button that opens a popover (the menu forms of the groups). */
function MenuButton({ ghost, label, icon, children }: { ghost: boolean; label: string; icon: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const className = `flex h-7 shrink-0 items-center gap-0.5 rounded-item px-1.5 text-dim hover:bg-raised/60 hover:text-text data-[popup-open]:bg-raised data-[popup-open]:text-text`;
  const face = (
    <>
      {icon}
      <ChevronDown size={12} strokeWidth={2} className="shrink-0 opacity-70" />
    </>
  );
  if (ghost) return <span className={className}>{face}</span>;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip label={label}>
        <Popover.Trigger aria-label={label} className={className}>
          {face}
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-40 outline-none">
          <Popover.Popup aria-label={label} className={`${popupClass} max-h-[calc(100vh-8rem)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto p-0`}>
            {children(() => setOpen(false))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const listItem = (active: boolean) =>
  `flex h-7 w-full items-center gap-2 rounded-item px-2 text-left text-[calc(12.5px*var(--font-scale))] ${active ? 'bg-raised text-text' : 'text-dim hover:bg-raised/60 hover:text-text'}`;

function ModeGroup({ form, ghost, context }: { form: Form; ghost: boolean; context: HeadModeContext }) {
  const t = useT();
  const run = (mode: HeadMode) => void mode.run(context);
  if (form === 'menu') {
    const current = activeMode(context);
    return (
      <div className={pill}>
        <MenuButton ghost={ghost} label={t.workbench.head.modeMenu} icon={current.icon({ size: iconSize })}>
          {(close) => (
            <div role="radiogroup" aria-label={t.modeSwitch.mode} className="flex flex-col gap-px p-1.5">
              {shownModes(context).map((mode) => {
                const blocked = mode.blocked?.(context) ?? false;
                return (
                  <button
                    key={mode.id}
                    role="radio"
                    aria-checked={mode.active(context)}
                    aria-disabled={blocked || undefined}
                    title={mode.tip(t, context)}
                    className={`${listItem(mode.active(context))} ${blocked ? 'cursor-default text-faint hover:bg-transparent hover:text-faint' : ''}`}
                    onClick={() => {
                      if (blocked) return;
                      run(mode);
                      close();
                    }}
                  >
                    {mode.icon({ size: iconSize })}
                    {mode.label(t)}
                  </button>
                );
              })}
            </div>
          )}
        </MenuButton>
      </div>
    );
  }
  return (
    <div role={ghost ? undefined : 'radiogroup'} aria-label={ghost ? undefined : t.modeSwitch.mode} className={pill}>
      {shownModes(context).map((mode) => (
        <Segment
          key={mode.id}
          ghost={ghost}
          form={form}
          active={mode.active(context)}
          blocked={mode.blocked?.(context)}
          label={mode.label(t)}
          tip={mode.tip(t, context)}
          shortcut={mode.shortcut?.(context)}
          icon={mode.icon({ size: iconSize })}
          onClick={() => run(mode)}
        />
      ))}
    </div>
  );
}

function ShadingGroup({ form, ghost, studio }: { form: Form; ghost: boolean; studio: boolean }) {
  const t = useT();
  const choices = useShadingChoices(studio);
  return (
    <div role={ghost ? undefined : 'radiogroup'} aria-label={ghost ? undefined : t.toolRail.shading} className={pill}>
      {choices.map((choice) => (
        <Segment
          key={choice.id}
          ghost={ghost}
          form={form}
          active={choice.active}
          label={choice.label}
          tip={choice.tip}
          shortcut={choice.shortcut}
          icon={<choice.icon size={iconSize} strokeWidth={1.75} fill={choice.id === 'solid' ? 'currentColor' : 'none'} />}
          onClick={choice.run}
        />
      ))}
    </div>
  );
}

/** The path tracer button: its name or only its icon. */
function PathTracerButton({ form, ghost }: { form: Form; ghost: boolean }) {
  const t = useT();
  const label = t.workbench.head.pathTracer;
  const renderKey = useShortcutLabel('render.open');
  const className = `flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-item text-[calc(12.5px*var(--font-scale))] whitespace-nowrap text-dim hover:bg-raised/60 hover:text-text ${form === 'icons' ? 'min-w-7 px-1.5' : 'px-3'}`;
  const content = (
    <>
      <Aperture size={iconSize} strokeWidth={1.75} className="shrink-0" />
      {form === 'labels' && label}
    </>
  );
  if (ghost) return <span className={className}>{content}</span>;
  return (
    <Tip label={t.studioRender.rendererTips.path} shortcut={renderKey}>
      <button aria-label={label} className={className} onClick={() => openRenderDialog()}>
        {content}
      </button>
    </Tip>
  );
}

function RenderGroup({ form, ghost }: { form: Form; ghost: boolean }) {
  return (
    <div className={pill}>
      <PathTracerButton form={form} ghost={ghost} />
      <StudioSettingsButton ghost={ghost} />
    </div>
  );
}

/**
 * Shading and, where there are render buttons, those too, in one popover: the menu form of the group, and the
 * only way to the shading in the places that show no head.
 */
function ViewMenu({ ghost, studio, render }: { ghost: boolean; studio: boolean; render: boolean }) {
  const t = useT();
  const choices = useShadingChoices(studio);
  const current = choices.find((choice) => choice.active) ?? choices[0];
  return (
    <MenuButton ghost={ghost} label={t.workbench.head.shadingMenu} icon={<current.icon size={iconSize} strokeWidth={1.75} fill={current.id === 'solid' ? 'currentColor' : 'none'} />}>
      {(close) => (
        <>
          <div role="radiogroup" aria-label={t.toolRail.shading} className="flex flex-col gap-px p-1.5">
            {choices.map((choice) => (
              <button
                key={choice.id}
                role="radio"
                aria-checked={choice.active}
                title={choice.tip}
                className={listItem(choice.active)}
                onClick={() => {
                  choice.run();
                  close();
                }}
              >
                <choice.icon size={iconSize} strokeWidth={1.75} fill={choice.id === 'solid' ? 'currentColor' : 'none'} />
                {choice.label}
              </button>
            ))}
          </div>
          {render && (
            <div className="flex flex-col gap-px border-t border-line p-1.5">
              <button
                className={listItem(false)}
                title={t.studioRender.rendererTips.path}
                onClick={() => {
                  close();
                  openRenderDialog();
                }}
              >
                <Aperture size={iconSize} strokeWidth={1.75} />
                {t.workbench.head.pathTracer}
              </button>
            </div>
          )}
          {render && (
            <div className="border-t border-line">
              <StudioSettingsBody />
            </div>
          )}
        </>
      )}
    </MenuButton>
  );
}

/** The shading as one menu button, for the places over the 3D view that show no head (paint, pixel art, display). */
export function ShadingMenuButton() {
  return (
    <div className="flex shrink-0 items-center">
      <ViewMenu ghost={false} studio={false} render={false} />
    </div>
  );
}

// ---- the head ---------------------------------------------------------------------------------------------

/** What the groups are in a form, as widths for the layout decision. */
function measure(ghosts: HTMLElement, gap: number, modes: boolean, render: boolean): HeadWidths {
  const width = (name: string) => ghosts.querySelector<HTMLElement>(`[data-ghost="${name}"]`)?.offsetWidth ?? 0;
  return {
    modes: modes ? { labels: width('modes-labels'), icons: width('modes-icons'), menu: width('modes-menu') } : { labels: 0, icons: 0, menu: 0 },
    shading: { labels: width('shading-labels'), icons: width('shading-icons'), menu: width('shading-menu') },
    render: render ? { labels: width('render-labels'), icons: width('render-icons') } : { labels: 0, icons: 0 },
    preview: width('preview'),
    gap,
  };
}

export function ViewportHead({ variant }: { variant: HeadVariant }) {
  const modes = variant !== 'compact';
  const render = variant === 'full';
  const context = useHeadModeContext();
  const [level, setLevel] = useState<HeadLevel>(0);
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  const box = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);

  // Measured before painting, every time the head renders (a language, font or density change renders it too).
  useLayoutEffect(() => {
    const container = box.current;
    const hidden = ghosts.current;
    if (!container || !hidden) return;
    const gap = right.current ? Number.parseFloat(getComputedStyle(right.current).columnGap) || 0 : 0;
    const next = headLevel(measure(hidden, gap, modes, render), container.clientWidth);
    if (next !== level) setLevel(next);
    // Where the head ends (it may be two rows), for what floats below it: the camera badge, the last operation.
    container.closest<HTMLElement>('[data-viewport-3d]')?.style.setProperty('--view-head-bottom', `${container.offsetTop + container.offsetHeight + 8}px`);
  });

  useLayoutEffect(() => {
    const view = box.current?.closest<HTMLElement>('[data-viewport-3d]');
    return () => void view?.style.removeProperty("--view-head-bottom");
  }, []);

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
  }, []);

  const modeForm: Form = level >= 4 ? 'menu' : level >= 2 ? 'icons' : 'labels';
  const shadingForm: Form = level >= 3 ? 'menu' : level >= 1 ? 'icons' : 'labels';
  const renderForm: Form = level >= 1 ? 'icons' : 'labels';
  return (
    <div ref={box} data-view-head data-level={level} className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-start justify-between gap-1.5">
      <div>{modes && <ModeGroup form={modeForm} ghost={false} context={context} />}</div>
      {/* Where even the menu forms do not fit side by side (a 3D view of 150 px), the right side takes a second row instead of overlapping. */}
      <div ref={right} className="ml-auto flex items-start justify-end gap-1.5">
        {shadingForm === 'menu' ? (
          <div className={pill}>
            <ViewMenu ghost={false} studio={render} render={render} />
          </div>
        ) : (
          <>
            <ShadingGroup form={shadingForm} ghost={false} studio={render} />
            {render && <RenderGroup form={renderForm} ghost={false} />}
          </>
        )}
        <div className={pill}>
          <PreviewOptionsButton />
        </div>
      </div>
      {/* The groups in every form, invisible, to measure what each takes. */}
      <div ref={ghosts} aria-hidden inert className="invisible absolute top-0 left-0 -z-10 flex flex-col items-start" data-view-head-ghosts>
        {modes && (
          <>
            <div data-ghost="modes-labels" className="w-max">
              <ModeGroup form="labels" ghost context={context} />
            </div>
            <div data-ghost="modes-icons" className="w-max">
              <ModeGroup form="icons" ghost context={context} />
            </div>
            <div data-ghost="modes-menu" className="w-max">
              <ModeGroup form="menu" ghost context={context} />
            </div>
          </>
        )}
        <div data-ghost="shading-labels" className="w-max">
          <ShadingGroup form="labels" ghost studio={render} />
        </div>
        <div data-ghost="shading-icons" className="w-max">
          <ShadingGroup form="icons" ghost studio={render} />
        </div>
        <div data-ghost="shading-menu" className="w-max">
          <div className={pill}>
            <ViewMenu ghost studio={render} render={render} />
          </div>
        </div>
        {render && (
          <>
            <div data-ghost="render-labels" className="w-max">
              <RenderGroup form="labels" ghost />
            </div>
            <div data-ghost="render-icons" className="w-max">
              <RenderGroup form="icons" ghost />
            </div>
          </>
        )}
        <div data-ghost="preview" className="w-max">
          <div className={pill}>
            <PreviewOptionsButton ghost />
          </div>
        </div>
      </div>
    </div>
  );
}
