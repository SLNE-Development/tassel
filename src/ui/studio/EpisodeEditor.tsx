// The cut workspace of an episode document: toolbar, 9:16 preview, inspector and the multi-track timeline.
import { Clapperboard, FileJson, Film, Link2, MessageSquarePlus, Music, Pause, Play, Plus, Type } from 'lucide-react';
import { useMemo } from 'react';
import { useApp } from '../../app/store';
import { anchorFor } from '../../core/studio/anchors';
import { resolveEpisode } from '../../core/studio/episode';
import { approvalStatuses, overlayKinds, type Episode, type OverlayKind } from '../../core/studio/types';
import { useT } from '../../i18n';
import { PickMenu } from '../controls';
import { notifySuccess } from '../toast';
import { EpisodeInspector } from './EpisodeInspector';
import { EpisodePreview } from './EpisodePreview';
import { EpisodeTimeline } from './EpisodeTimeline';
import { smallButton } from './fields';
import { pickFile, pickSavePath, run, select, togglePlay, useStudioUi } from './studioUi';

/** Toolbar buttons keep their label on one line; the toolbar scrolls when the window is narrow. */
const tool = `${smallButton} shrink-0 whitespace-nowrap`;

const at = (episode: Episode, t: number) => anchorFor(episode.timing, t);
const plus = (episode: Episode, t: number, seconds: number) => anchorFor(episode.timing, t + seconds);

export function EpisodeEditor({ docId }: { docId: string }) {
  const tt = useT();
  const t = tt.studio.episode;
  const episode = useApp((s) => s.docs[docId]?.state.episode);
  const docName = useApp((s) => s.docs[docId]?.name ?? '');
  const time = useStudioUi((s) => s.time[docId] ?? 0);
  const playing = useStudioUi((s) => s.playing === docId);
  const selectedId = useStudioUi((s) => s.selected[docId] ?? null);
  const resolved = useMemo(() => (episode ? resolveEpisode(episode, episode.formatCache ?? null) : null), [episode]);
  if (!episode || !resolved) return null;

  const lastScene = episode.shots[episode.shots.length - 1]?.scene;
  const addShot = async () => {
    const scene = lastScene ?? (await pickFile('Tessel', ['tessel']));
    if (!scene) return;
    const out = await run<{ shots: { id: string }[] }>('episode.set_shots', { mode: 'merge', shots: [{ scene, from: at(episode, time), to: plus(episode, time, 3) }] });
    if (out) select(docId, out.shots[out.shots.length - 1].id);
  };
  const addOverlay = async (kind: OverlayKind) => {
    const defaults: Record<OverlayKind, Record<string, unknown>> = {
      subtitles: { from: 0, to: 'ende' },
      label: { text: t.newLabel },
      nametag: { text: 'Name', object: '' },
      progress: { steps: ['1', '2', '3'], current: 0 },
      question: { text: '?', answers: ['A', 'B', 'C'], correct: 0 },
      title: { text: docName },
    };
    const params = { kind, from: at(episode, time), to: plus(episode, time, 2.5), ...defaults[kind] };
    if (kind === 'nametag') delete (params as Record<string, unknown>).object;
    const out = await run<{ id: string }>('episode.add_overlay', params);
    if (out) select(docId, out.id);
  };
  const addAudio = async () => {
    const path = await pickFile(t.audioFiles, ['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac', 'opus']);
    if (!path) return;
    const out = await run<{ id: string }>('episode.add_audio', { kind: episode.audio.some((a) => a.kind === 'voice') ? 'effect' : 'voice', path, at: at(episode, time) });
    if (out) select(docId, out.id);
  };

  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-ink">
      {/* Toolbar */}
      <div className="flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-panel px-2">
        <button className={tool} aria-label={playing ? t.pause : t.play} title={playing ? t.pause : t.play} onClick={() => togglePlay(docId, resolved.duration)}>
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <span className="tnum w-24 shrink-0 text-center text-[calc(12px*var(--font-scale))] text-text">
          {time.toFixed(2)} / {resolved.duration.toFixed(1)} s
        </span>
        <button
          className={tool}
          onClick={async () => {
            const path = await pickFile(t.timingFiles, ['json']);
            if (!path) return;
            const out = await run<{ sentences: number; reanchored: number }>('episode.import_timing', { path });
            if (out) notifySuccess(t.timingImported(out.sentences, out.reanchored));
          }}
        >
          <FileJson size={13} /> {t.importTiming}
        </button>
        <span className="mx-1 h-5 w-px bg-line" />
        <button className={tool} onClick={addShot}>
          <Plus size={13} /> {t.add.shot}
        </button>
        <button className={tool} onClick={async () => { const out = await run<{ id: string }>('episode.add_clip', { at: at(episode, time), sceneFrom: 0 }); if (out) select(docId, out.id); }}>
          <Plus size={13} /> {t.add.clip}
        </button>
        <div className="w-36 shrink-0">
          <PickMenu<OverlayKind> label={t.add.overlay} value={null} placeholder={`+ ${t.add.overlay}`} options={overlayKinds.map((k) => ({ value: k, title: t.overlayKinds[k] }))} onChange={addOverlay} />
        </div>
        <button className={tool} onClick={addAudio}>
          <Music size={13} /> {t.add.audio}
        </button>
        <button className={tool} onClick={async () => { const out = await run<{ id: string }>('episode.comment', { at: at(episode, time), text: t.newComment, author: 'user' }); if (out) select(docId, out.id); }}>
          <MessageSquarePlus size={13} /> {t.add.comment}
        </button>
        <span className="mx-1 h-5 w-px bg-line" />
        <button
          className={tool}
          title={episode.formatPath ?? undefined}
          onClick={async () => {
            const path = await pickFile(t.format, ['tessel']);
            if (path) await run('episode.set_format', { path });
          }}
        >
          <Link2 size={13} /> {episode.formatCache?.name ?? t.setFormat}
        </button>
        {episode.formatPath && (
          <button className={tool} onClick={() => run('episode.set_format', { path: null })}>
            <Type size={13} /> {t.clearFormat}
          </button>
        )}
        <div className="w-32 shrink-0">
          <PickMenu
            label={t.version(episode.version)}
            value={episode.status}
            placeholder=""
            options={approvalStatuses.map((s) => ({ value: s, title: `${t.status[s]} · v${episode.version}` }))}
            onChange={(status) => run('episode.set_status', { status })}
          />
        </div>
        <button className={tool} onClick={() => run('episode.set_status', { status: 'draft', newVersion: true })}>
          {t.newVersion}
        </button>
        <span className="flex-1" />
        <button className={tool} onClick={() => run('storyboard.new', { fromEpisode: docId, name: `${docName} Storyboard` })}>
          <Clapperboard size={13} /> {t.storyboard}
        </button>
        <button
          className={`${tool} border-accent text-accent`}
          onClick={async () => {
            const path = await pickSavePath(t.videoFile, 'mp4', docName);
            if (!path) return;
            notifySuccess(t.rendering);
            const out = await run<{ path: string }>('episode.render', { path });
            if (out) notifySuccess(t.rendered(out.path));
          }}
        >
          <Film size={13} /> {t.render}
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
        <EpisodePreview docId={docId} episode={episode} />
        <EpisodeInspector docId={docId} episode={episode} resolved={resolved} selectedId={selectedId} />
      </div>
      <div className="h-[clamp(180px,34%,340px)] shrink-0">
        <EpisodeTimeline docId={docId} episode={episode} resolved={resolved} />
      </div>
    </div>
  );
}
