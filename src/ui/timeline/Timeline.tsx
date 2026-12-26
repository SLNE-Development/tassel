import { Menu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import { AlertTriangle, Bone, Check, Clock, Ellipsis, Eye, Layers, MousePointer2, EyeOff, Film, Diamond, DiamondMinus, DiamondPlus, Maximize2, Pause, Play, Repeat, SkipBack, SkipForward, Spline, StepBack, StepForward, Video, X, type LucideIcon } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { animationRange, frameOf, pause, setFrame, setTimelineOpen, usePlayback } from '../../app/playback';
import { onAppearanceChange } from '../../app/preferences';
import { execute, selectDocState, useApp } from '../../app/store';
import { DEFAULT_FPS, DEFAULT_FRAME_COUNT, MAX_FPS, MAX_FRAME_COUNT, MAX_KEY_FRAME } from '../../core/animation';
import { clipLoops } from '../../core/clips';
import { formatSeconds, trackChannels } from '../../core/playhead';
import { showsStaticPose } from '../../core/rig/rigMode';
import { own } from '../../core/state';
import { keyInterpolations, type Animation } from '../../core/types';
import { visibilitySpans } from '../../core/animVisibility';
import { checkAnimation, type AnimIssue } from '../../core/animWrites';
import { ANIM_TOOLS_PANEL, applyPresetTo, droppedPreset, isPresetDrag, useAnimTools } from '../animation/animToolsUi';
import { openPanel, usePanelOpen } from '../layout/layoutStore';
import { getT, useT } from '../../i18n';
import { dispatch, runAction, shortcutLabel } from '../actions';
import { useKeymapChanges, useShortcutLabel } from '../useShortcutLabel';
import { Segmented } from '../controls';
import { PanelHeader } from '../layout/PanelHeader';
import { timelineRowIds } from './rows';
import { toolbarLevel, toolbarShape, type ToolbarLevel, type ToolbarShape, type ToolbarWidths } from './toolbarLayout';
import { itemClass, popupClass } from '../menu';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';
import { notifyError } from '../toast';
import { ClipBar } from './ClipBar';
import { boneRowId, boneTrackOf, parseBoneRow } from './boneRows';
import { toggleLoop } from './clipActions';
import { failedKeyDrag, keyDragFrame, releasedKeyDrag, type KeyMove, type KeyPress } from './keyDrag';
import { CAMERA_ROW, keyInterpolation, pickKey, selectedKey, setKeyInterpolation, useTimeline } from './timelineActions';
import { trackRowHeight } from '../density';
import { KEY_STEP, maxSpan, zoomWindow } from './zoomWindow';
import { PAD, RULER_HEIGHT, drawRows, drawRuler, keyNear, readPalette, xFrame, type Palette, type Row, type Scale } from './tracksCanvas';

const LABEL_WIDTH = 132;
/** Rows drawn before the list is measured. */
const VISIBLE_ROWS = 4;

const iconButton = (active = false) =>
  `flex h-7 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-md px-1.5 text-[calc(12.5px*var(--font-scale))] disabled:pointer-events-none disabled:text-faint/50 ${
    active ? 'bg-raised text-accent' : 'text-dim hover:bg-raised hover:text-text'
  }`;

/** A timeline button bound to a UI action: tooltip, shortcut and behaviour come from the action. */
function ActionButton({ id, label, icon: Icon, active, disabled, text }: { id: string; label: string; icon: LucideIcon; active?: boolean; disabled?: boolean; text?: boolean }) {
  useKeymapChanges();
  return (
    <Tip label={label} shortcut={shortcutLabel(id)} side="top">
      <button aria-label={label} aria-pressed={active} disabled={disabled} className={iconButton(active)} onClick={() => void runAction(id)}>
        <Icon size={15} strokeWidth={1.75} />
        {/* The words only where the toolbar has the room for them (toolbarLayout.ts). */}
        {text && <span className="pr-0.5 whitespace-nowrap">{label}</span>}
      </button>
    </Tip>
  );
}

const Divider = () => <div aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line-strong" />;

function Transport() {
  const t = useT().timeline;
  const playing = usePlayback((s) => s.playing !== null);
  // The loop flag of the active clip if it has one, else the timeline's own (clipActions.ts `toggleLoop`).
  const fallbackLoop = usePlayback((s) => s.loop);
  const loop = useApp((s) => clipLoops(selectDocState(s).animation, fallbackLoop));
  const editing = useApp((s) => showsStaticPose(selectDocState(s)));
  return (
    <div role="group" aria-label={t.title} className="flex items-center">
      <ActionButton id="timeline.start" label={t.toStart} icon={SkipBack} />
      <ActionButton id="timeline.previous_key" label={t.previousKey} icon={StepBack} disabled={editing} />
      <ActionButton id="timeline.play" label={playing ? t.pause : t.play} icon={playing ? Pause : Play} active={playing} disabled={editing} />
      <ActionButton id="timeline.next_key" label={t.nextKey} icon={StepForward} disabled={editing} />
      <ActionButton id="timeline.end" label={t.toEnd} icon={SkipForward} />
      <Tip label={t.loop} side="top">
        <button aria-label={t.loop} aria-pressed={loop} className={iconButton(loop)} onClick={() => void toggleLoop()}>
          <Repeat size={15} strokeWidth={1.75} />
        </button>
      </Tip>
    </div>
  );
}

/** The time of the current frame, as the readout shows it. */
function useTimeText(): string {
  const t = useT();
  const docId = useApp((s) => s.activeDocId);
  const fps = useApp((s) => selectDocState(s).animation?.fps ?? DEFAULT_FPS);
  const frame = usePlayback((s) => frameOf(docId, s));
  return `${formatSeconds(frame / fps, t.locale)} s`;
}

/** Current frame (editable, scrubbable) and, where there is room, its time. */
function Readout({ seconds }: { seconds: boolean }) {
  const t = useT();
  const docId = useApp((s) => s.activeDocId);
  const animation = useApp((s) => selectDocState(s).animation);
  const frame = usePlayback((s) => frameOf(docId, s));
  const time = useTimeText();
  const frameCount = animation?.frameCount ?? DEFAULT_FRAME_COUNT;
  const go = (value: number) => {
    pause();
    setFrame(value);
  };
  return (
    // Scrubbing a number must not drag the panel.
    <div data-no-dock-drag className="flex items-center gap-2">
      {/* Narrower where the time beside it has gone (the narrowest toolbar). */}
      <div className={seconds ? FRAME_WIDTH : FRAME_WIDTH_NARROW}>
        <ScrubField wide label={t.timeline.frame} ariaLabel={t.timeline.frame} color="var(--dim)" value={frame} step={0.2} integer min={0} max={frameCount - 1} onCommit={go} onScrub={go} />
      </div>
      {seconds && (
        <span className="tnum min-w-[4.25rem] shrink-0 whitespace-nowrap text-[calc(12.5px*var(--font-scale))] text-dim" aria-live="off">
          {time}
        </span>
      )}
    </div>
  );
}

/**
 * The measuring copies of the readout and the range fields: boxes of the same widths (fixed in rem), with no
 * fields in them, so that they take no part in what the playback or the document change.
 */
const FRAME_WIDTH = 'w-[6.25rem]';
const FRAME_WIDTH_NARROW = 'w-[4.75rem]';
function ReadoutGhost({ seconds }: { seconds: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <div className={seconds ? FRAME_WIDTH : FRAME_WIDTH_NARROW} />
      {seconds && <span className="min-w-[4.25rem] shrink-0" />}
    </div>
  );
}

function RangeGhost() {
  return (
    <div className="flex items-center gap-1.5">
      <div className="w-[4.75rem]" />
      <div className="w-[6.75rem]" />
    </div>
  );
}

function RangeFields({ column }: { column?: boolean }) {
  const t = useT().timeline;
  const animation = useApp((s) => selectDocState(s).animation);
  const set = (params: { fps?: number; frameCount?: number }) => void execute('anim.set_range', params).catch(notifyError);
  return (
    <div data-no-dock-drag className={`flex gap-1.5 ${column ? 'flex-col items-start' : 'items-center'}`}>
      <div className="w-[4.75rem]">
        <ScrubField wide label={t.fps} ariaLabel={t.fps} color="var(--dim)" value={animation?.fps ?? DEFAULT_FPS} step={0.1} min={1} max={MAX_FPS} onCommit={(fps) => set({ fps })} />
      </div>
      <div className="w-[6.75rem]">
        <ScrubField wide label={t.length} ariaLabel={t.length} color="var(--dim)" value={animation?.frameCount ?? DEFAULT_FRAME_COUNT} step={0.5} integer min={1} max={MAX_FRAME_COUNT} onCommit={(frameCount) => set({ frameCount })} />
      </div>
    </div>
  );
}

/** How the value travels on from the picked key. */
/** The interpolation of the picked key (null: no key picked). */
function useInterpolation() {
  const state = useApp(selectDocState);
  const picked = useTimeline((s) => s.selectedKey);
  const key = picked ? selectedKey(state) : null;
  return key ? keyInterpolation(state, key) : null;
}

const chooseInterpolation = (mode: (typeof keyInterpolations)[number]) => void Promise.resolve(setKeyInterpolation(mode)).catch(notifyError);

function InterpolationMenu() {
  const t = useT().timeline;
  const current = useInterpolation();
  return (
    <Menu.Root>
      <Tip label={t.interpolation} side="top">
        <Menu.Trigger aria-label={t.interpolation} disabled={current === null} className={`${iconButton()} data-[popup-open]:bg-raised data-[popup-open]:text-text`}>
          <Spline size={15} strokeWidth={1.75} />
        </Menu.Trigger>
      </Tip>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={6} className="z-50 outline-none">
          <Menu.Popup className={popupClass}>
            <Menu.RadioGroup value={current ?? ''}>
              {keyInterpolations.map((mode) => (
                <Menu.RadioItem key={mode} value={mode} closeOnClick className={itemClass} onClick={() => chooseInterpolation(mode)}>
                  <span className="flex w-4 shrink-0 justify-center">
                    <Menu.RadioItemIndicator>
                      <Check size={14} strokeWidth={2.25} />
                    </Menu.RadioItemIndicator>
                  </span>
                  <span>{t.interpolations[mode]}</span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

// ---- the toolbar -----------------------------------------------------------------------------------------
// One line: the groups below, in the forms toolbarLayout.ts decides on from their measured widths. What leaves the
// line is in the overflow menu or the range popover; the close button and the rows switch live in the tab strip.

const group = 'flex items-center';

function KeysGroup({ names }: { names: boolean }) {
  const t = useT().timeline;
  return (
    <div className={group}>
      <ActionButton id="timeline.set_key" label={t.setKey} icon={DiamondPlus} text={names} />
      <ActionButton id="timeline.delete_key" label={t.deleteKey} icon={DiamondMinus} />
      <InterpolationMenu />
    </div>
  );
}

function VisibilityGroup() {
  const tools = useT().animTools;
  return (
    <div className={group}>
      <ActionButton id="timeline.show_from_here" label={tools.showFromHere} icon={Eye} />
      <ActionButton id="timeline.hide_from_here" label={tools.hideFromHere} icon={EyeOff} />
    </div>
  );
}

function CameraGroup({ names }: { names: boolean }) {
  const t = useT().timeline;
  const cameraView = usePlayback((s) => s.cameraView);
  return (
    <div className={group}>
      <ActionButton id="timeline.set_camera_key" label={t.setCameraKey} icon={Diamond} text={names} />
      <ActionButton id="timeline.camera_view" label={t.cameraView} icon={Video} active={cameraView} />
    </div>
  );
}

function ToolsToggle() {
  const tools = useT().animTools;
  const open = usePanelOpen(ANIM_TOOLS_PANEL);
  return <ActionButton id="animtools.toggle" label={tools.toggle} icon={Film} active={open} />;
}

const menuFace = (open?: boolean) => `${iconButton()} data-[popup-open]:bg-raised data-[popup-open]:text-text ${open ? 'bg-raised text-text' : ''}`;

/** Frame rate and length in one popover button, where the fields do not fit the line. */
function RangeMenu() {
  const t = useT().timeline;
  return (
    <Popover.Root>
      <Tip label={t.rangeMenu} side="top">
        <Popover.Trigger aria-label={t.rangeMenu} className={menuFace()}>
          <Clock size={15} strokeWidth={1.75} />
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={6} className="z-50 outline-none">
          <Popover.Popup aria-label={t.rangeMenu} className={`${popupClass} max-h-[var(--available-height)] overflow-y-auto p-2.5`}>
            <RangeFields column />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** A menu entry bound to a UI action: the name, a check where it is on, the shortcut. */
function ActionItem({ id, label, icon: Icon, checked }: { id: string; label: string; icon: LucideIcon; checked?: boolean }) {
  const shortcut = shortcutLabel(id);
  const body = (
    <>
      <Icon size={14} strokeWidth={1.75} className="shrink-0" />
      <span className="flex-1 whitespace-nowrap">{label}</span>
      {shortcut && <span className="ml-4 text-faint">{shortcut}</span>}
    </>
  );
  // An entry that is on or off says so to screen readers too (a checkbox item), as the pressed toolbar button did.
  if (checked === undefined) {
    return (
      <Menu.Item className={itemClass} onClick={() => void runAction(id)}>
        {body}
      </Menu.Item>
    );
  }
  return (
    <Menu.CheckboxItem checked={checked} closeOnClick onCheckedChange={() => void runAction(id)} className={itemClass}>
      {body}
      <span className="flex w-4 shrink-0 justify-center">
        <Menu.CheckboxItemIndicator>
          <Check size={14} strokeWidth={2.25} className="text-accent" />
        </Menu.CheckboxItemIndicator>
      </span>
    </Menu.CheckboxItem>
  );
}

/** The measuring copy of a menu button: a plain box, no subscriptions. */
function MenuGhost({ icon }: { icon: ReactNode }) {
  return <span className={menuFace()}>{icon}</span>;
}

const separator = <div role="separator" className="my-1 h-px bg-line" />;

/** What the line has no room for: the groups that left it, each control with its tooltip text and shortcut. */
function OverflowMenu({ shape }: { shape: ToolbarShape }) {
  const t = useT().timeline;
  const tools = useT().animTools;
  const cameraView = usePlayback((s) => s.cameraView);
  const toolsOpen = usePanelOpen(ANIM_TOOLS_PANEL);
  const current = useInterpolation();
  const time = useTimeText();
  return (
    <Menu.Root>
      <Tip label={t.more} side="top">
        <Menu.Trigger aria-label={t.more} className={menuFace()}>
          <Ellipsis size={15} strokeWidth={1.75} />
        </Menu.Trigger>
      </Tip>
      <Menu.Portal>
        <Menu.Positioner side="top" align="end" sideOffset={6} className="z-50 outline-none">
          {/* Never taller than the room there is (a short window): it scrolls instead of running off the screen. */}
          <Menu.Popup className={`${popupClass} max-h-[var(--available-height)] overflow-y-auto`}>
            {!shape.seconds && (
              <>
                <div className="tnum px-2.5 py-1 text-faint">
                  {time}
                </div>
                {separator}
              </>
            )}
            {!shape.keys && (
              <>
                <ActionItem id="timeline.set_key" label={t.setKey} icon={DiamondPlus} />
                <ActionItem id="timeline.delete_key" label={t.deleteKey} icon={DiamondMinus} />
                <Menu.Group>
                  <Menu.GroupLabel className="flex items-center gap-2 px-2.5 pt-1.5 pb-0.5 text-faint">
                    <Spline size={14} strokeWidth={1.75} className="shrink-0" />
                    {t.interpolation}
                  </Menu.GroupLabel>
                  <Menu.RadioGroup value={current ?? ''}>
                    {keyInterpolations.map((mode) => (
                      <Menu.RadioItem key={mode} value={mode} disabled={current === null} closeOnClick className={itemClass} onClick={() => chooseInterpolation(mode)}>
                        <span className="flex w-4 shrink-0 justify-center">
                          <Menu.RadioItemIndicator>
                            <Check size={14} strokeWidth={2.25} />
                          </Menu.RadioItemIndicator>
                        </span>
                        <span>{t.interpolations[mode]}</span>
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioGroup>
                </Menu.Group>
                {separator}
              </>
            )}
            <ActionItem id="timeline.show_from_here" label={tools.showFromHere} icon={Eye} />
            <ActionItem id="timeline.hide_from_here" label={tools.hideFromHere} icon={EyeOff} />
            {separator}
            <ActionItem id="timeline.set_camera_key" label={t.setCameraKey} icon={Diamond} />
            <ActionItem id="timeline.camera_view" label={t.cameraView} icon={Video} checked={cameraView} />
            {separator}
            <ActionItem id="animtools.toggle" label={tools.toggle} icon={Film} checked={toolsOpen} />
            {separator}
            <ActionItem id="timeline.toggle" label={t.close} icon={X} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The toolbar's parts in every form, measured by the ghosts. */
function measureToolbar(ghosts: HTMLElement): ToolbarWidths {
  const width = (name: string) => ghosts.querySelector<HTMLElement>(`[data-ghost="${name}"]`)?.offsetWidth ?? 0;
  return {
    transport: width('transport'),
    readout: { full: width('readout-full'), frame: width('readout-frame') },
    keys: { labels: width('keys-labels'), icons: width('keys-icons') },
    visibility: width('visibility'),
    camera: { labels: width('camera-labels'), icons: width('camera-icons') },
    range: { fields: width('range-fields'), menu: width('range-menu') },
    tools: width('tools'),
    more: width('more'),
    divider: width('divider'),
  };
}

function Header() {
  const [level, setLevel] = useState<ToolbarLevel>(0);
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  const box = useRef<HTMLElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);

  // Measured before painting, every time the toolbar renders (a language, font or density change renders it too).
  useLayoutEffect(() => {
    const container = box.current;
    const hidden = ghosts.current;
    if (!container || !hidden) return;
    const style = getComputedStyle(container);
    const available = container.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
    const next = toolbarLevel(measureToolbar(hidden), available);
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
  }, []);

  const shape = toolbarShape(level);
  const left: { key: string; node: ReactNode }[] = [
    { key: 'transport', node: <Transport /> },
    { key: 'readout', node: <Readout seconds={shape.seconds} /> },
    ...(shape.keys ? [{ key: 'keys', node: <KeysGroup names={shape.names} /> }] : []),
    ...(shape.visibility ? [{ key: 'visibility', node: <VisibilityGroup /> }] : []),
    ...(shape.camera ? [{ key: 'camera', node: <CameraGroup names={shape.names} /> }] : []),
  ];
  const right: { key: string; node: ReactNode }[] = [
    { key: 'range', node: shape.rangeFields ? <RangeFields /> : <RangeMenu /> },
    ...(shape.tools ? [{ key: 'tools', node: <ToolsToggle /> }] : []),
    ...(shape.more ? [{ key: 'more', node: <OverflowMenu shape={shape} /> }] : []),
  ];
  return (
    <header ref={box} data-toolbar-level={level} className="relative flex min-h-9 shrink-0 flex-wrap items-center gap-y-0.5 overflow-hidden border-b border-line px-1.5 py-1">
      {left.map((part, i) => (
        <Fragment key={part.key}>
          {i > 0 && <Divider />}
          {part.node}
        </Fragment>
      ))}
      <div className="ml-auto flex items-center">
        {right.map((part, i) => (
          <Fragment key={part.key}>
            {(i > 0 || left.length > 0) && <Divider />}
            {part.node}
          </Fragment>
        ))}
      </div>
      {/* The parts in every form, invisible, to measure what each takes. */}
      <div ref={ghosts} aria-hidden inert className="invisible absolute top-0 left-0 -z-10 flex flex-col items-start">
        <div data-ghost="transport" className="w-max">
          <Transport />
        </div>
        <div data-ghost="readout-full" className="w-max">
          <ReadoutGhost seconds />
        </div>
        <div data-ghost="readout-frame" className="w-max">
          <ReadoutGhost seconds={false} />
        </div>
        <div data-ghost="keys-labels" className="w-max">
          <KeysGroup names />
        </div>
        <div data-ghost="keys-icons" className="w-max">
          <KeysGroup names={false} />
        </div>
        <div data-ghost="visibility" className="w-max">
          <VisibilityGroup />
        </div>
        <div data-ghost="camera-labels" className="w-max">
          <CameraGroup names />
        </div>
        <div data-ghost="camera-icons" className="w-max">
          <CameraGroup names={false} />
        </div>
        <div data-ghost="range-fields" className="w-max">
          <RangeGhost />
        </div>
        <div data-ghost="range-menu" className="w-max">
          <MenuGhost icon={<Clock size={15} strokeWidth={1.75} />} />
        </div>
        <div data-ghost="tools" className="w-max">
          <ToolsToggle />
        </div>
        <div data-ghost="more" className="w-max">
          <MenuGhost icon={<Ellipsis size={15} strokeWidth={1.75} />} />
        </div>
        <div data-ghost="divider" className="w-max">
          <Divider />
        </div>
      </div>
    </header>
  );
}

/**
 * A row with what is drawn besides its keys: the visibility bar of an object with visibility keys
 * (`staticVisible` null = the camera row) and the frames anim.check finds a problem on.
 */
function withExtras(row: Row, animation: Animation | undefined, staticVisible: boolean | null, issues: readonly AnimIssue[]): Row {
  const own_ = row.id === CAMERA_ROW ? '' : row.id;
  const found = issues.filter((i) => i.id === own_);
  const extra: Partial<Row> = {};
  if (found.length > 0) extra.warnings = found.map((i) => ({ from: i.from, to: i.to }));
  if (staticVisible !== null) {
    const track = animation ? own(animation.tracks, row.id) : undefined;
    if (track?.visible && track.visible.length > 0) extra.visibility = visibilitySpans(track, staticVisible);
  }
  if (found.length > 0) extra.messages = found.map((i) => i.message);
  return { ...row, ...extra };
}

/** The ruler and the key rows of the selection. */
function Tracks() {
  const t = useT().timeline;
  const setKeyLabel = useShortcutLabel('timeline.set_key');
  const tools = useT().animTools;
  const docId = useApp((s) => s.activeDocId);
  const state = useApp(selectDocState);
  const frame = usePlayback((s) => frameOf(docId, s));
  const fontScale = useApp((s) => s.preferences.fontScale ?? 1);
  const picked = useTimeline((s) => s.selectedKey);
  const rowHeight = useApp((s) => trackRowHeight(s.preferences));
  const { animation, selection, objects, rig } = state;
  const frameCount = animation?.frameCount ?? DEFAULT_FRAME_COUNT;

  const rowMode = useApp((s) => s.preferences.timelineRows);
  const { order } = state;

  const issues = useMemo(() => checkAnimation(state), [animation, objects]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo((): Row[] => {
    const camera: Row = { id: CAMERA_ROW, label: t.cameraRow, lists: animation && animation.camera.length > 0 ? [animation.camera] : [] };
    const list: Row[] = [withExtras(camera, animation, null, issues)];
    for (const id of timelineRowIds({ animation, selection, objects, order }, rowMode)) {
      const object = own(objects, id);
      if (object) list.push(withExtras({ id, label: object.name, lists: trackChannels(animation ? own(animation.tracks, id) : undefined) }, animation, object.visible, issues));
    }
    // The selected bones of the armature in pose mode or bone editing, below the objects.
    const armature = rig ? own(objects, rig.objectId)?.armature : undefined;
    for (const bone of rig && armature ? armature.bones.filter((b) => rig.bones.includes(b.id)) : []) {
      const row = boneRowId(rig!.objectId, bone.id);
      list.push({ id: row, label: bone.name, lists: trackChannels(boneTrackOf({ animation }, row)) });
    }
    return list;
  }, [animation, selection, objects, order, rig, rowMode, t.cameraRow, issues]);
  const hasKeys = animation !== undefined && (animation.camera.length > 0 || Object.keys(animation.tracks).length > 0 || Object.keys(animation.bones ?? {}).length > 0);

  // The frames in view; null shows the whole animation.
  const [zoom, setZoom] = useState<{ start: number; end: number } | null>(null);
  useEffect(() => setZoom(null), [docId]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scrollTop, setScrollTop] = useState(0);
  const [drag, setDrag] = useState<KeyMove | null>(null);
  const [palette, setPalette] = useState<Palette | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLCanvasElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const read = () => setPalette(readPalette());
    read();
    // The tokens are applied to the document a moment after the preference changes.
    return onAppearanceChange(() => requestAnimationFrame(read));
  }, []);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setSize({ width: Math.max(0, element.clientWidth - LABEL_WIDTH), height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const scale: Scale = useMemo(() => ({ start: zoom?.start ?? 0, end: zoom?.end ?? Math.max(1, frameCount - 1), width: Math.max(size.width, 2 * PAD + 1) }), [zoom, frameCount, size.width]);

  useEffect(() => {
    if (!palette || size.width === 0) return;
    if (ruler.current) drawRuler(ruler.current, scale, frameCount, frame, fontScale, palette);
    if (canvas.current) drawRows(canvas.current, scale, { rows, rowHeight, scrollTop, height: size.height, frameCount, playhead: frame, selected: picked, drag }, palette);
  }, [palette, scale, size, rows, scrollTop, frameCount, frame, fontScale, rowHeight, picked, drag]);

  // Ctrl + wheel (or the wheel over the ruler) zooms about the pointer, Shift + wheel moves along the time.
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      const overRuler = event.currentTarget === ruler.current;
      if (!overRuler && !event.ctrlKey && !event.shiftKey) return;
      event.preventDefault();
      const s = scaleRef.current;
      const span = s.end - s.start;
      const limit = maxSpan(animationRange(useApp.getState().activeDocId).frameCount);
      if (event.shiftKey && !event.ctrlKey) {
        const shift = ((event.deltaY || event.deltaX) / 100) * span * 0.15;
        const start = Math.max(-span * 0.2, Math.min(s.start + shift, limit - span));
        setZoom({ start, end: start + span });
        return;
      }
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      setZoom(zoomWindow(s, Math.exp(event.deltaY * 0.0015), xFrame(s, event.clientX - rect.left), limit));
    };
    const targets = [ruler.current, canvas.current].filter((e): e is HTMLCanvasElement => e !== null);
    for (const target of targets) target.addEventListener('wheel', onWheel, { passive: false });
    return () => targets.forEach((target) => target.removeEventListener('wheel', onWheel));
  }, []);

  // The zoom actions of the keyboard: a step about the middle of what is shown, or the whole animation again.
  const lastZoomRequest = useRef(useTimeline.getState().zoomRequest);
  useEffect(
    () =>
      useTimeline.subscribe((state) => {
        const request = state.zoomRequest;
        if (request === lastZoomRequest.current) return;
        lastZoomRequest.current = request;
        if (request.kind === 'fit') return setZoom(null);
        const s = scaleRef.current;
        const limit = maxSpan(animationRange(useApp.getState().activeDocId).frameCount);
        setZoom(zoomWindow(s, request.kind === 'in' ? 1 / KEY_STEP : KEY_STEP, (s.start + s.end) / 2, limit));
      }),
    [],
  );

  const frameAt = (event: ReactPointerEvent<HTMLCanvasElement>) => Math.round(xFrame(scale, event.clientX - event.currentTarget.getBoundingClientRect().left));

  const scrubbing = useRef(false);
  // The pressed key marker and whether the pointer has left the click tolerance yet.
  const press = useRef<KeyPress | null>(null);
  const pressStarted = useRef(false);
  const scrub = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    pause();
    setFrame(frameAt(event));
  };
  const endPointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    scrubbing.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onRulerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubbing.current = true;
    scrub(event);
  };

  const onRowsDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    const row = rows[Math.floor((event.clientY - rect.top + scrollTop) / rowHeight)];
    const key = row ? keyNear(row, scale, event.clientX - rect.left, 7) : null;
    if (row && key !== null) {
      // A key: pick it, show its frame, and let it be dragged to another one.
      const pressedIn = useApp.getState().activeDocId;
      useTimeline.setState({ selectedKey: pickKey(row.id, key, pressedIn) });
      pause();
      setFrame(key, pressedIn);
      press.current = { x: event.clientX - rect.left, from: key };
      pressStarted.current = false;
      setDrag({ row: row.id, from: key, to: key, documentId: pressedIn });
      return;
    }
    useTimeline.setState({ selectedKey: null });
    scrubbing.current = true;
    scrub(event);
  };

  const onRowsMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (drag) {
      const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
      const to = press.current ? keyDragFrame(press.current, x, scale, pressStarted.current, MAX_KEY_FRAME) : null;
      if (to === null) return;
      pressStarted.current = true;
      if (to !== drag.to) setDrag({ ...drag, to });
    } else if (scrubbing.current) scrub(event);
  };

  const onRowsUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    endPointer(event);
    const moved = drag;
    setDrag(null);
    const call = releasedKeyDrag(moved, CAMERA_ROW, useApp.getState().docs);
    if (!moved || !call) return;
    if (call === 'gone') return notifyError(new Error(getT().viewportNotices.keyDragGone));
    const { params, options } = call;
    const pressedIn = moved.documentId;
    // One command, so one undo step; the key stays picked on its new frame.
    execute('anim.move_key', params, options)
      .then(() => {
        useTimeline.setState({ selectedKey: pickKey(moved.row, moved.to, pressedIn) });
        setFrame(moved.to, pressedIn);
      })
      .catch((error) => notifyError(failedKeyDrag(error, pressedIn, useApp.getState().docs, getT().viewportNotices.keyDragGone)));
  };

  const firstRow = Math.floor(scrollTop / rowHeight);
  const visible = rows.slice(firstRow, firstRow + Math.ceil((size.height || VISIBLE_ROWS * rowHeight) / rowHeight) + 1);

  return (
    // Keeps the ruler and two rows; in a lower place the panel scrolls.
    <div className="relative flex flex-1 flex-col" style={{ minHeight: RULER_HEIGHT + 2 * rowHeight }}>
      <div className="flex shrink-0 border-b border-line" style={{ height: RULER_HEIGHT }}>
        <div className="flex shrink-0 items-center justify-end pr-1" style={{ width: LABEL_WIDTH }}>
          {zoom && (
            <Tip label={t.fit} side="top">
              <button aria-label={t.fit} className="flex size-5 items-center justify-center rounded text-faint hover:bg-raised hover:text-text" onClick={() => setZoom(null)}>
                <Maximize2 size={12} strokeWidth={1.75} />
              </button>
            </Tip>
          )}
        </div>
        <canvas
          ref={ruler}
          role="img"
          aria-label={t.ruler}
          className="block cursor-ew-resize touch-none"
          style={{ width: scale.width, height: RULER_HEIGHT }}
          onPointerDown={onRulerDown}
          onPointerMove={(event) => scrubbing.current && scrub(event)}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onDoubleClick={() => setZoom(null)}
        />
      </div>
      <div ref={scroller} className="relative min-h-0 flex-1 basis-0 overflow-x-hidden overflow-y-auto" onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
        <div className="relative" style={{ height: Math.max(rows.length * rowHeight, size.height) }}>
          <canvas
            ref={canvas}
            role="img"
            aria-label={t.keys}
            className="sticky top-0 block touch-none"
            style={{ marginLeft: LABEL_WIDTH, width: scale.width, height: size.height }}
            onPointerDown={onRowsDown}
            onPointerMove={onRowsMove}
            onPointerUp={onRowsUp}
            onPointerCancel={(event) => {
              endPointer(event);
              setDrag(null);
            }}
            // A motion preset dropped on a row: that object (the selection on the camera row) from the frame under the pointer.
            onDragOver={(event) => {
              if (!isPresetDrag(event)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
            }}
            onDrop={(event) => {
              const preset = droppedPreset(event);
              if (!preset) return;
              event.preventDefault();
              const rect = event.currentTarget.getBoundingClientRect();
              const row = rows[Math.floor((event.clientY - rect.top + scrollTop) / rowHeight)];
              // Presets move objects, not bones.
              if (row && parseBoneRow(row.id)) return;
              const at = Math.max(0, Math.round(xFrame(scale, event.clientX - rect.left)));
              void applyPresetTo(preset, row && row.id !== CAMERA_ROW ? [row.id] : undefined, at);
            }}
          />
          {visible.map((row, i) => (
            <div
              key={row.id}
              className="absolute left-0 flex items-center gap-1.5 border-b border-line pr-2 pl-2.5 text-[calc(12px*var(--font-scale))] text-dim"
              style={{ top: (firstRow + i) * rowHeight, height: rowHeight, width: LABEL_WIDTH }}
            >
              {row.id === CAMERA_ROW && <Video size={12} strokeWidth={1.75} className="shrink-0 text-faint" />}
              {parseBoneRow(row.id) && <Bone size={12} strokeWidth={1.75} className="shrink-0 text-faint" />}
              <span className={`min-w-0 truncate ${row.lists.length > 0 ? 'text-text' : ''}`}>{row.label}</span>
              {row.messages && (
                <Tip label={row.messages.join('\n\n')} side="top">
                  <button
                    aria-label={tools.tabs.checks}
                    className="ml-auto flex shrink-0 text-danger"
                    onClick={() => {
                      useAnimTools.setState({ tab: 'checks' });
                      openPanel(ANIM_TOOLS_PANEL);
                    }}
                  >
                    <AlertTriangle size={12} strokeWidth={2} />
                  </button>
                </Tip>
              )}
            </div>
          ))}
        </div>
      </div>
      {!hasKeys && (
        <p className="pointer-events-none absolute right-3 bottom-2 max-w-[calc(100%-9.5rem)] truncate rounded-md bg-panel/90 px-2 py-0.5 text-[calc(12px*var(--font-scale))] text-faint" style={{ left: LABEL_WIDTH + 8 }}>
          {t.empty(setKeyLabel)}
        </p>
      )}
    </div>
  );
}

/** Which objects get a row: every animated one (plus the selection), or the selection only. A preference. */
function RowsOption({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <>
      <span className="hidden @[22rem]:inline">{text}</span>
      <Icon size={13} strokeWidth={1.75} aria-hidden className="mx-auto @[22rem]:hidden" />
    </>
  );
}

function RowsSwitch() {
  const t = useT().workbench.timelineRows;
  const mode = useApp((s) => s.preferences.timelineRows);
  return (
    // Switching must not drag the panel.
    // In a narrow strip (the container is the tab strip, see Dock.tsx) the names are icons, so that nothing covers the tab title.
    <div data-no-dock-drag className="w-14 @[22rem]:w-[calc(12.5rem*var(--font-scale))] max-w-[calc(100%-7rem)]" title={mode === 'all' ? t.allTip : t.selectionTip}>
      <Segmented
        label={t.label}
        value={mode}
        options={[
          { value: 'all', ariaLabel: t.all, title: <RowsOption icon={Layers} text={t.all} /> },
          { value: 'selection', ariaLabel: t.selection, title: <RowsOption icon={MousePointer2} text={t.selection} /> },
        ]}
        onChange={(timelineRows) => void dispatch('preferences.set', { timelineRows })}
      />
    </div>
  );
}

/** The timeline panel: docked under the views by default. */
export function TimelinePanel() {
  const t = useT().timeline;
  return (
    <section aria-label={t.title} data-panel-flush className="@container flex min-h-0 min-w-0 flex-col overflow-x-hidden overflow-y-auto bg-panel">
      <PanelHeader>
        <RowsSwitch />
      </PanelHeader>
      <Header />
      <ClipBar />
      <Tracks />
    </section>
  );
}

/** Shown over the viewport while it looks through the animated camera: says so, and leads back. */
export function CameraViewBadge(): ReactNode {
  const t = useT().timeline;
  useKeymapChanges();
  const active = usePlayback((s) => s.cameraView);
  const possible = useApp((s) => {
    const state = selectDocState(s);
    return !state.edit && s.workspace !== 'paint' && (state.animation?.camera.length ?? 0) > 0;
  });
  if (!active || !possible) return null;
  return (
    // Below the viewport head, wherever it ends (the head sets --view-head-bottom on the 3D view, also when it has two rows).
    <div className="pointer-events-none absolute inset-x-0 top-[var(--view-head-bottom,0.75rem)] flex justify-center">
      <div className="pointer-events-auto flex h-7 items-center gap-1.5 rounded-full border border-accent/60 bg-overlay/95 pr-1 pl-2.5 text-[calc(12px*var(--font-scale))] text-text shadow-pop backdrop-blur-sm">
        <Video size={13} strokeWidth={1.75} className="text-accent" />
        {t.cameraView}
        <Tip label={t.leaveCameraView} shortcut={shortcutLabel('timeline.camera_view')}>
          <button aria-label={t.leaveCameraView} className="flex size-5 items-center justify-center rounded-full text-dim hover:bg-raised hover:text-text" onClick={() => usePlayback.setState({ cameraView: false })}>
            <X size={12} strokeWidth={2} />
          </button>
        </Tip>
      </div>
    </div>
  );
}
