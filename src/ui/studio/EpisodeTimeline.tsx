// The multi-track timeline of an episode: text (the script, readable), shots, animation clips, overlays,
// audio and comment markers, with a ruler and the playhead. Click an item to edit it in the inspector.
import { useMemo, useRef, type PointerEvent, type ReactNode } from 'react';
import type { ResolvedEpisode } from '../../core/studio/episode';
import type { Episode } from '../../core/studio/types';
import { useT } from '../../i18n';
import { select, setTime, setZoom, useStudioUi } from './studioUi';

const LABEL_WIDTH = 92;
const ROW = 30;

/** Overlapping items spread over lanes: the lane of each item (greedy, by start). */
export function lanes(items: readonly { start: number; end: number }[]): number[] {
  const ends: number[] = [];
  const order = items.map((item, i) => ({ item, i })).sort((a, b) => a.item.start - b.item.start);
  const out = new Array<number>(items.length).fill(0);
  for (const { item, i } of order) {
    let lane = ends.findIndex((end) => end <= item.start);
    if (lane < 0) lane = ends.push(0) - 1;
    ends[lane] = item.end;
    out[i] = lane;
  }
  return out;
}

const stem = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.tessel$/i, '');

function Block({ x, w, lane, color, selected, title, children, onClick }: { x: number; w: number; lane?: number; color: string; selected: boolean; title: string; children: ReactNode; onClick(): void }) {
  return (
    <button
      title={title}
      className={`absolute flex items-center overflow-hidden rounded-[4px] px-1.5 text-left text-[calc(11px*var(--font-scale))] text-white/95 ${selected ? 'ring-2 ring-accent' : 'ring-1 ring-black/30 hover:brightness-110'}`}
      style={{ left: x, width: Math.max(4, w), top: 3 + (lane ?? 0) * 13, height: lane === undefined ? ROW - 6 : 12, background: color }}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <span className="truncate">{children}</span>
    </button>
  );
}

export function EpisodeTimeline({ docId, episode, resolved }: { docId: string; episode: Episode; resolved: ResolvedEpisode }) {
  const t = useT().studio.episode;
  const time = useStudioUi((s) => s.time[docId] ?? 0);
  const selected = useStudioUi((s) => s.selected[docId] ?? null);
  const duration = Math.max(5, resolved.duration);
  const scroller = useRef<HTMLDivElement>(null);
  const pps = useStudioUi((s) => s.zoom[docId]) ?? Math.max(8, Math.min(120, ((scroller.current?.clientWidth ?? 900) - LABEL_WIDTH - 24) / duration));
  const width = duration * pps + 40;
  const x = (s: number) => s * pps;
  const overlayLanes = useMemo(() => lanes(resolved.overlays), [resolved.overlays]);
  const audioEnds = resolved.audio.map((a) => (a.duration !== undefined ? a.start + a.duration : duration));
  const audioLanes = useMemo(() => lanes(resolved.audio.map((a, i) => ({ start: a.start, end: audioEnds[i] }))), [resolved.audio]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (id: string) => select(docId, id);

  const seek = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setTime(docId, Math.min(duration, Math.max(0, (e.clientX - box.left) / pps)));
  };
  const ticks = useMemo(() => {
    const step = pps > 60 ? 1 : pps > 25 ? 2 : pps > 10 ? 5 : 10;
    return Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step);
  }, [duration, pps]);

  const rows: { key: string; label: string; height: number; content: ReactNode }[] = [
    {
      key: 'text',
      label: t.tracks.text,
      height: ROW + 10,
      content: episode.timing.sentences.map((s, i) => (
        <button
          key={i}
          title={`${i + 1}: ${s.text}`}
          className="absolute top-1 flex h-[calc(100%-8px)] items-start overflow-hidden rounded-[4px] bg-raised px-1 text-left text-[calc(10.5px*var(--font-scale))] leading-tight text-text ring-1 ring-line hover:ring-accent"
          style={{ left: x(s.t0), width: Math.max(4, x(s.t1 - s.t0)) }}
          onClick={(e) => {
            e.stopPropagation();
            setTime(docId, s.t0);
          }}
        >
          <span className="line-clamp-2">
            <b className="text-faint">{i + 1}</b> {s.text}
          </span>
        </button>
      )),
    },
    {
      key: 'shots',
      label: t.tracks.shots,
      height: ROW,
      content: resolved.shots.map((s) => (
        <Block key={s.id} x={x(s.start)} w={x(s.end - s.start)} color="#3d6fd1" selected={selected === s.id} title={`${s.name || stem(s.scene)} (${s.start}–${s.end} s)`} onClick={() => pick(s.id)}>
          {s.name || stem(s.scene)}
        </Block>
      )),
    },
    {
      key: 'clips',
      label: t.tracks.clips,
      height: ROW,
      content: resolved.clips.map((c) => {
        const length = c.sceneTo !== undefined ? (c.sceneTo - c.sceneFrom) / c.speed : 1;
        return (
          <Block key={c.id} x={x(c.start)} w={x(Math.max(0.3, length))} color="#8a55c9" selected={selected === c.id} title={c.name || c.id} onClick={() => pick(c.id)}>
            {c.name || `${c.sceneFrom}s`}
          </Block>
        );
      }),
    },
    {
      key: 'overlays',
      label: t.tracks.overlays,
      height: Math.max(ROW, 6 + (Math.max(0, ...overlayLanes) + 1) * 13),
      content: resolved.overlays.map((o, i) => (
        <Block key={o.id} x={x(o.start)} w={x(o.end - o.start)} lane={Math.max(0, ...overlayLanes) > 0 ? overlayLanes[i] : undefined} color="#c9562f" selected={selected === o.id} title={`${t.overlayKinds[o.kind]}: ${o.text ?? ''}`} onClick={() => pick(o.id)}>
          {t.overlayKinds[o.kind]}
          {o.text ? `: ${o.text}` : ''}
        </Block>
      )),
    },
    {
      key: 'audio',
      label: t.tracks.audio,
      height: Math.max(ROW, 6 + (Math.max(0, ...audioLanes) + 1) * 13),
      content: resolved.audio.map((a, i) => (
        <Block
          key={a.id}
          x={x(a.start)}
          w={x(audioEnds[i] - a.start)}
          lane={Math.max(0, ...audioLanes) > 0 ? audioLanes[i] : undefined}
          color={a.kind === 'voice' ? '#2f9e6b' : a.kind === 'music' ? '#1f7f8c' : '#b58a1b'}
          selected={selected === a.id}
          title={`${t.audioKinds[a.kind]}: ${a.path ?? a.effect ?? ''}`}
          onClick={() => pick(a.id)}
        >
          {t.audioKinds[a.kind]}: {stem(a.path ?? a.effect ?? '')}
        </Block>
      )),
    },
    {
      key: 'comments',
      label: t.tracks.comments,
      height: 22,
      content: resolved.comments.map((c) => (
        <button
          key={c.id}
          title={`${c.author}: ${c.text}`}
          aria-label={c.text}
          className={`absolute top-1 size-0 border-x-[7px] border-t-[12px] border-x-transparent ${c.resolved ? 'border-t-faint' : 'border-t-[#f2c500]'} ${selected === c.id ? 'drop-shadow-[0_0_2px_var(--accent)]' : ''}`}
          style={{ left: x(c.t) - 7 }}
          onClick={(e) => {
            e.stopPropagation();
            pick(c.id);
            setTime(docId, c.t);
          }}
        />
      )),
    },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col border-t border-line bg-panel">
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-auto" onWheel={(e) => e.ctrlKey && setZoom(docId, pps * (e.deltaY < 0 ? 1.2 : 1 / 1.2))}>
        <div className="relative" style={{ width: width + LABEL_WIDTH }}>
          {/* Ruler */}
          <div className="sticky top-0 z-10 flex h-6 border-b border-line bg-panel">
            <div className="sticky left-0 z-10 shrink-0 bg-panel" style={{ width: LABEL_WIDTH }} />
            <div className="relative h-full cursor-col-resize" style={{ width }} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e); }} onPointerMove={(e) => e.buttons === 1 && seek(e)}>
              {ticks.map((s) => (
                <span key={s} className="tnum absolute top-0 h-full border-l border-line pl-1 text-[calc(10px*var(--font-scale))] text-faint" style={{ left: x(s) }}>
                  {s}s
                </span>
              ))}
            </div>
          </div>
          {rows.map((row) => (
            <div key={row.key} className="flex border-b border-line/60" style={{ height: row.height }}>
              <div className="sticky left-0 z-10 flex shrink-0 items-center bg-panel px-2 text-[calc(11.5px*var(--font-scale))] font-medium text-dim" style={{ width: LABEL_WIDTH }}>
                {row.label}
              </div>
              <div className="relative h-full" style={{ width }} onClick={() => select(docId, null)}>
                {row.content}
              </div>
            </div>
          ))}
          {/* Playhead */}
          <div className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-accent" style={{ left: LABEL_WIDTH + x(time) }} />
        </div>
      </div>
    </div>
  );
}
