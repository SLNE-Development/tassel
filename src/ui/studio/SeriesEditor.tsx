// The style editor of a series format document: the overlay style of every kind with a live preview drawn
// by the same painter the episode render uses, and the format's intro/outro, music, effects, voice and rules.
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../../app/store';
import { resolveEpisode, newEpisode } from '../../core/studio/episode';
import { overlayItems } from '../../core/studio/overlays';
import { overlayKinds, type Episode, type OverlayKind, type SeriesFormat, type TitleCard } from '../../core/studio/types';
import { useT } from '../../i18n';
import { paintItems } from '../../studio/painter';
import { Switch } from '../controls';
import { ColorRow, FieldRow, NumberRow, SectionTitle, smallButton, TextAreaRow, TextField } from './fields';
import { pickFile, run } from './studioUi';

const W = 324;
const H = 576;

/** A one-sentence episode that shows a sample of an overlay kind. */
function sampleEpisode(kind: OverlayKind, sample: ReturnType<typeof useT>['studio']['series']['sample']): Episode {
  const base = newEpisode();
  const words = sample.subtitles.split(' ').map((w, i) => ({ w, t: 0.2 * i, d: 0.2 }));
  const overlay =
    kind === 'subtitles'
      ? { id: 'o', kind, from: 0, to: 10 }
      : kind === 'label'
        ? { id: 'o', kind, from: 0, to: 10, text: sample.label, x: 0.5, y: 0.3 }
        : kind === 'nametag'
          ? { id: 'o', kind, from: 0, to: 10, text: sample.nametag, point: [0, 0, 0] as [number, number, number] }
          : kind === 'progress'
            ? { id: 'o', kind, from: 0, to: 10, steps: sample.progress, current: 1 }
            : kind === 'question'
              ? { id: 'o', kind, from: 0, to: 10, text: sample.question, answers: sample.answers, correct: 1, revealAt: 0 }
              : { id: 'o', kind, from: 0, to: 10, text: sample.title };
  return { ...base, timing: { sentences: [{ text: sample.subtitles, t0: 0, t1: 10 }], words }, overlays: [overlay] };
}

function Preview({ series, kind }: { series: SeriesFormat; kind: OverlayKind }) {
  const sample = useT().studio.series.sample;
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g) return;
    const gradient = g.createLinearGradient(0, 0, 0, H);
    gradient.addColorStop(0, '#8fb8de');
    gradient.addColorStop(0.55, '#cfe0c3');
    gradient.addColorStop(1, '#6f9b5a');
    g.fillStyle = gradient;
    g.fillRect(0, 0, W, H);
    const episode = sampleEpisode(kind, sample);
    const resolved = resolveEpisode(episode);
    const items = overlayItems(episode, resolved, series, { t: 0.5, width: W, height: H, camera: { position: [0, 0, 6], target: [0, 0, 0], fov: 50 }, scene: null });
    paintItems(g, items);
  }, [series, kind, sample]);
  return <canvas ref={canvas} width={W} height={H} className="rounded-lg shadow-pop ring-1 ring-line-strong" style={{ width: W, height: H }} />;
}

function CardRows({ label, card, onCommit }: { label: string; card: TitleCard | null; onCommit(card: TitleCard | null): void }) {
  const t = useT().studio.series;
  return (
    <>
      <FieldRow title={label}>
        <Switch label={label} checked={card !== null} onChange={(on) => onCommit(on ? { text: label, seconds: 1.5, background: '#000000ff' } : null)} />
      </FieldRow>
      {card && (
        <>
          <FieldRow title={t.cardText}>
            <TextField label={t.cardText} value={card.text} onCommit={(text) => onCommit({ ...card, text })} />
          </FieldRow>
          <NumberRow label={t.cardSeconds} value={card.seconds} min={0} max={60} onCommit={(seconds) => onCommit({ ...card, seconds })} />
          <ColorRow label={t.cardBackground} value={card.background} onCommit={(background) => background && onCommit({ ...card, background })} />
        </>
      )}
    </>
  );
}

export function SeriesEditor({ docId }: { docId: string }) {
  const tt = useT();
  const t = tt.studio.series;
  const kinds = tt.studio.episode.overlayKinds;
  const series = useApp((s) => s.docs[docId]?.state.series);
  const [kind, setKind] = useState<OverlayKind>('subtitles');
  if (!series) return null;
  const style = series.styles[kind];
  const setStyle = (changes: Record<string, unknown>) => run('format.set_style', { kind, style: changes });
  const set = (changes: Record<string, unknown>) => run('format.set', changes);

  return (
    <div className="absolute inset-0 z-10 flex bg-ink">
      <div className="flex w-[21rem] shrink-0 flex-col overflow-y-auto border-r border-line bg-panel p-3">
        <SectionTitle>{t.styles}</SectionTitle>
        <div role="tablist" className="mb-2 flex flex-wrap gap-1">
          {overlayKinds.map((k) => (
            <button key={k} role="tab" aria-selected={k === kind} className={`rounded-md px-2 py-1 text-[calc(12px*var(--font-scale))] ${k === kind ? 'bg-raised text-text ring-1 ring-line-strong' : 'text-dim hover:text-text'}`} onClick={() => setKind(k)}>
              {kinds[k]}
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <FieldRow title={t.style.font}>
            <TextField label={t.style.font} value={style.font} onCommit={(font) => font && setStyle({ font })} />
          </FieldRow>
          <NumberRow label={t.style.size} value={style.size} step={1} min={4} max={400} onCommit={(size) => setStyle({ size })} />
          <FieldRow title={t.style.bold}>
            <Switch label={t.style.bold} checked={style.bold} onChange={(bold) => setStyle({ bold })} />
          </FieldRow>
          <FieldRow title={t.style.uppercase}>
            <Switch label={t.style.uppercase} checked={style.uppercase} onChange={(uppercase) => setStyle({ uppercase })} />
          </FieldRow>
          <ColorRow label={t.style.color} value={style.color} onCommit={(color) => color && setStyle({ color })} />
          <ColorRow label={t.style.background} value={style.background} nullable onCommit={(background) => setStyle({ background })} />
          <ColorRow label={t.style.outline} value={style.outline} nullable onCommit={(outline) => setStyle({ outline })} />
          <NumberRow label={t.style.outlineWidth} value={style.outlineWidth} step={0.5} min={0} max={40} onCommit={(outlineWidth) => setStyle({ outlineWidth })} />
          <NumberRow label={t.style.padding} value={style.padding} step={1} min={0} max={200} onCommit={(padding) => setStyle({ padding })} />
          <NumberRow label={t.style.radius} value={style.radius} step={1} min={0} max={200} onCommit={(radius) => setStyle({ radius })} />
          <ColorRow label={t.style.accent} value={style.accent} onCommit={(accent) => accent && setStyle({ accent })} />
          <NumberRow label={t.style.y} value={style.y} step={0.01} min={0} max={1} onCommit={(y) => setStyle({ y })} />
          <SectionTitle>{t.style.rules}</SectionTitle>
          {style.rules.map((rule, i) => (
            <div key={i} className="flex items-center gap-1">
              <TextField label={t.style.match} value={rule.match} onCommit={(match) => match && setStyle({ rules: style.rules.map((r, j) => (j === i ? { ...r, match } : r)) })} />
              <input type="color" aria-label={t.style.color} className="h-7 w-9 shrink-0 rounded-md bg-ink" value={rule.color.slice(0, 7)} onChange={(e) => setStyle({ rules: style.rules.map((r, j) => (j === i ? { ...r, color: e.currentTarget.value } : r)) })} />
              <button aria-label={tt.studio.delete} className="rounded p-1 text-dim hover:text-text" onClick={() => setStyle({ rules: style.rules.filter((_, j) => j !== i) })}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button className={smallButton} onClick={() => setStyle({ rules: [...style.rules, { match: 'Detlef', color: '#e0262b' }] })}>
            <Plus size={13} /> {t.style.addRule}
          </button>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 p-4">
        <span className="text-[calc(12px*var(--font-scale))] text-dim">{t.preview}</span>
        <Preview series={series} kind={kind} />
      </div>
      <div className="flex w-[21rem] shrink-0 flex-col gap-2 overflow-y-auto border-l border-line bg-panel p-3">
        <SectionTitle>{t.general}</SectionTitle>
        <FieldRow title={t.name}>
          <TextField label={t.name} value={series.name} onCommit={(name) => name && set({ name })} />
        </FieldRow>
        <CardRows label={t.intro} card={series.intro} onCommit={(intro) => set({ intro })} />
        <CardRows label={t.outro} card={series.outro} onCommit={(outro) => set({ outro })} />
        <SectionTitle>{t.music}</SectionTitle>
        <FieldRow title={t.music}>
          <div className="flex gap-1">
            <TextField label={t.music} value={series.music?.path ?? ''} mono onCommit={(path) => set({ music: path ? { path, volume: series.music?.volume ?? 0.5 } : null })} />
            <button className={smallButton} onClick={async () => { const path = await pickFile(tt.studio.episode.audioFiles, ['wav', 'mp3', 'ogg', 'flac', 'm4a']); if (path) await set({ music: { path, volume: series.music?.volume ?? 0.5 } }); }}>
              …
            </button>
          </div>
        </FieldRow>
        {series.music && <NumberRow label={t.musicVolume} value={series.music.volume} step={0.01} min={0} max={16} onCommit={(volume) => set({ music: { ...series.music!, volume } })} />}
        <SectionTitle>{t.duck}</SectionTitle>
        <NumberRow label={t.duckGain} value={series.duck.gain} step={0.01} min={0} max={1} onCommit={(gain) => set({ duck: { ...series.duck, gain } })} />
        <NumberRow label={t.attack} value={series.duck.attack} step={0.05} min={0} max={5} onCommit={(attack) => set({ duck: { ...series.duck, attack } })} />
        <NumberRow label={t.release} value={series.duck.release} step={0.05} min={0} max={10} onCommit={(release) => set({ duck: { ...series.duck, release } })} />
        <SectionTitle>{t.effects}</SectionTitle>
        {series.effects.map((effect, i) => (
          <div key={i} className="flex items-center gap-1">
            <TextField label={t.effectName} value={effect.name} onCommit={(name) => name && set({ effects: series.effects.map((e, j) => (j === i ? { ...e, name } : e)) })} />
            <span className="max-w-24 truncate text-[calc(11px*var(--font-scale))] text-faint" title={effect.path}>
              {effect.path.split(/[\\/]/).pop()}
            </span>
            <button aria-label={tt.studio.delete} className="rounded p-1 text-dim hover:text-text" onClick={() => set({ effects: series.effects.filter((_, j) => j !== i) })}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <button
          className={smallButton}
          onClick={async () => {
            const path = await pickFile(tt.studio.episode.audioFiles, ['wav', 'mp3', 'ogg', 'flac', 'm4a']);
            if (!path) return;
            const name = (path.split(/[\\/]/).pop() ?? 'Effekt').replace(/\.[^.]+$/, '');
            await set({ effects: [...series.effects, { name, path, volume: 1 }] });
          }}
        >
          <Plus size={13} /> {t.addEffect}
        </button>
        <SectionTitle>{t.voice}</SectionTitle>
        <FieldRow title={t.voiceName}>
          <TextField label={t.voiceName} value={series.voice.name} onCommit={(name) => set({ voice: { ...series.voice, name } })} />
        </FieldRow>
        <NumberRow label={t.speed} value={series.voice.speed} step={0.01} min={0.25} max={4} onCommit={(speed) => set({ voice: { ...series.voice, speed } })} />
        <NumberRow label={t.volume} value={series.voice.volume} step={0.01} min={0} max={16} onCommit={(volume) => set({ voice: { ...series.voice, volume } })} />
        <TextAreaRow label={t.notes} value={series.voice.notes} onCommit={(notes) => set({ voice: { ...series.voice, notes } })} />
        <SectionTitle>{t.languageRules}</SectionTitle>
        <TextAreaRow label={t.languageRules} value={series.languageRules} rows={5} placeholder={t.languageHint} onCommit={(languageRules) => set({ languageRules })} />
      </div>
    </div>
  );
}
