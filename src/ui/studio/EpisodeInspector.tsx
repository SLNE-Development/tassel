// The inspector of the episode editor: the fields of the selected shot, clip, overlay, audio clip or comment,
// or (nothing selected) the episode settings, the script and the problems of the resolved times.
import { FolderOpen, Trash2, Video } from 'lucide-react';
import type { ReactNode } from 'react';
import { services, useApp } from '../../app/store';
import type { ResolvedEpisode } from '../../core/studio/episode';
import type { AnimClip, AudioClip, Episode, Overlay, Shot, ShotCamera, StudioComment, TimeRef } from '../../core/studio/types';
import { shadings, type Vec3 } from '../../core/types';
import { useT } from '../../i18n';
import { PickMenu, Switch } from '../controls';
import { ColorRow, FieldRow, lines, NumberRow, SectionTitle, smallButton, TextAreaRow, TextField, TimeField, Vec3Row } from './fields';
import { notifyInfo } from '../toast';
import { pickFile, run, select, setTime } from './studioUi';

type Item = { list: 'shots'; item: Shot } | { list: 'clips'; item: AnimClip } | { list: 'overlays'; item: Overlay } | { list: 'audio'; item: AudioClip } | { list: 'comments'; item: StudioComment };

function findSelected(episode: Episode, id: string | null): Item | null {
  if (!id) return null;
  for (const list of ['shots', 'clips', 'overlays', 'audio', 'comments'] as const) {
    const item = (episode[list] as readonly { id: string }[]).find((x) => x.id === id);
    if (item) return { list, item } as Item;
  }
  return null;
}

const normalize = (path: string) => path.replace(/\\/g, '/').toLowerCase();

/** The camera of the scene's own tab (its remembered viewport camera), if the scene is open. */
function sceneTabCamera(scene: string, fov: number): ShotCamera | null {
  const app = useApp.getState();
  const doc = Object.values(app.docs).find((d) => (d.filePath && normalize(d.filePath) === normalize(scene)) || d.name === scene);
  if (!doc || !services.viewport) return null;
  const pose = services.viewport.getCamera({ id: doc.id, state: doc.state });
  return { position: pose.position, target: pose.target, fov };
}

function CameraRows({ label, camera, onCommit }: { label: string; camera: ShotCamera | undefined; onCommit(camera: ShotCamera | null): void }) {
  const t = useT().studio.episode.fields;
  return (
    <>
      <FieldRow title={label}>
        <Switch label={label} checked={camera !== undefined} onChange={(on) => onCommit(on ? { position: [8, 6, 8], target: [0, 1, 0], fov: 40 } : null)} />
      </FieldRow>
      {camera && (
        <>
          <Vec3Row label={t.position} value={camera.position as Vec3} onCommit={(position) => onCommit({ ...camera, position })} />
          <Vec3Row label={t.target} value={camera.target as Vec3} onCommit={(target) => onCommit({ ...camera, target })} />
          <NumberRow label={t.fov} value={camera.fov} step={0.5} min={1} max={170} onCommit={(fov) => onCommit({ ...camera, fov })} />
        </>
      )}
    </>
  );
}

function ShotFields({ shot, resolved }: { shot: Shot; resolved?: { start: number; end: number } }) {
  const t = useT().studio.episode;
  const set = (changes: Record<string, unknown>) => run('episode.update_item', { id: shot.id, changes });
  return (
    <>
      <FieldRow title={t.fields.name}>
        <TextField label={t.fields.name} value={shot.name} onCommit={(name) => set({ name })} />
      </FieldRow>
      <FieldRow title={t.fields.scene}>
        <div className="flex gap-1">
          <TextField label={t.fields.scene} value={shot.scene} mono onCommit={(scene) => scene && set({ scene })} />
          <button className={smallButton} aria-label={t.fields.scene} onClick={async () => { const path = await pickFile('Tessel', ['tessel']); if (path) await set({ scene: path }); }}>
            <FolderOpen size={13} />
          </button>
        </div>
      </FieldRow>
      <TimeField label={t.fields.from} value={shot.from} resolved={resolved?.start} onCommit={(from) => set({ from })} />
      <TimeField label={t.fields.to} value={shot.to} resolved={resolved?.end} onCommit={(to) => set({ to })} />
      <NumberRow label={t.fields.sceneStart} value={shot.sceneStart} min={0} onCommit={(sceneStart) => set({ sceneStart })} />
      <FieldRow title={t.fields.shading}>
        <PickMenu label={t.fields.shading} value={shot.shading ?? null} placeholder="—" options={shadings.map((s) => ({ value: s, title: s }))} onChange={(shading) => set({ shading })} />
      </FieldRow>
      <SectionTitle>{t.fields.camera}</SectionTitle>
      <CameraRows label={t.fields.camera} camera={shot.camera} onCommit={(camera) => set({ camera: camera ?? undefined, ...(camera ? {} : { cameraEnd: undefined }) })} />
      {shot.camera && <CameraRows label={t.fields.cameraEnd} camera={shot.cameraEnd} onCommit={(cameraEnd) => set({ cameraEnd: cameraEnd ?? undefined })} />}
      <button
        className={`${smallButton} mt-2 w-full`}
        onClick={() => {
          const camera = sceneTabCamera(shot.scene, shot.camera?.fov ?? 40);
          if (camera) void set({ camera });
          else notifyInfo(t.sceneNotOpen);
        }}
      >
        <Video size={13} /> {t.sceneCamera}
      </button>
    </>
  );
}

function ClipFields({ clip, start }: { clip: AnimClip; start?: number }) {
  const t = useT().studio.episode;
  const set = (changes: Record<string, unknown>) => run('episode.update_item', { id: clip.id, changes });
  return (
    <>
      <FieldRow title={t.fields.name}>
        <TextField label={t.fields.name} value={clip.name} onCommit={(name) => set({ name })} />
      </FieldRow>
      <FieldRow title={t.fields.scene}>
        <TextField label={t.fields.scene} value={clip.scene ?? ''} mono onCommit={(scene) => set({ scene: scene || undefined })} />
      </FieldRow>
      <TimeField label={t.fields.at} value={clip.at} resolved={start} onCommit={(at) => set({ at })} />
      <NumberRow label={t.fields.sceneFrom} value={clip.sceneFrom} min={0} onCommit={(sceneFrom) => set({ sceneFrom })} />
      <NumberRow label={t.fields.sceneTo} value={clip.sceneTo ?? 0} min={0} onCommit={(sceneTo) => set({ sceneTo: sceneTo > 0 ? sceneTo : undefined })} />
      <NumberRow label={t.fields.speed} value={clip.speed} min={0.01} step={0.05} onCommit={(speed) => set({ speed })} />
    </>
  );
}

function OverlayFields({ overlay, resolved }: { overlay: Overlay; resolved?: { start: number; end: number; reveal?: number } }) {
  const t = useT().studio.episode;
  const set = (changes: Record<string, unknown>) => run('episode.update_item', { id: overlay.id, changes });
  const style = overlay.style ?? {};
  const setStyle = (changes: Record<string, unknown>) => set({ style: { ...style, ...changes } });
  return (
    <>
      <FieldRow title={t.fields.kind}>
        <span className="text-[calc(12.5px*var(--font-scale))] text-text">{t.overlayKinds[overlay.kind]}</span>
      </FieldRow>
      <TimeField label={t.fields.from} value={overlay.from} resolved={resolved?.start} onCommit={(from) => set({ from })} />
      <TimeField label={t.fields.to} value={overlay.to} resolved={resolved?.end} onCommit={(to) => set({ to })} />
      {overlay.kind !== 'progress' && <TextAreaRow label={t.fields.text} value={overlay.text ?? ''} rows={2} onCommit={(text) => set({ text: text || undefined })} />}
      {overlay.kind === 'subtitles' && (
        <FieldRow title={t.fields.mode}>
          <PickMenu label={t.fields.mode} value={overlay.mode ?? 'words'} placeholder="" options={(['words', 'sentence'] as const).map((m) => ({ value: m, title: t.modes[m] }))} onChange={(mode) => set({ mode })} />
        </FieldRow>
      )}
      {overlay.kind === 'label' && (
        <>
          <NumberRow label={t.fields.x} value={overlay.x ?? 0.5} step={0.01} min={0} max={1} onCommit={(x) => set({ x })} />
          <NumberRow label={t.fields.y} value={overlay.y ?? 0.5} step={0.01} min={0} max={1} onCommit={(y) => set({ y })} />
        </>
      )}
      {overlay.kind === 'nametag' && (
        <>
          <FieldRow title={t.fields.object}>
            <TextField label={t.fields.object} value={overlay.object ?? ''} onCommit={(object) => set({ object: object || undefined })} />
          </FieldRow>
          <Vec3Row label={t.fields.offset} value={(overlay.offset ?? [0, 0.4, 0]) as Vec3} onCommit={(offset) => set({ offset })} />
          <Vec3Row label={t.fields.point} value={(overlay.point ?? [0, 0, 0]) as Vec3} onCommit={(point) => set({ point })} />
        </>
      )}
      {overlay.kind === 'progress' && (
        <>
          <TextAreaRow label={`${t.fields.steps} (${t.fields.lines})`} value={(overlay.steps ?? []).join('\n')} onCommit={(text) => set({ steps: lines(text) })} />
          <NumberRow label={t.fields.current} value={overlay.current ?? 0} step={1} integer min={0} onCommit={(current) => set({ current })} />
        </>
      )}
      {overlay.kind === 'question' && (
        <>
          <TextAreaRow label={`${t.fields.answers} (${t.fields.lines})`} value={(overlay.answers ?? []).join('\n')} onCommit={(text) => set({ answers: lines(text) })} />
          <NumberRow label={t.fields.correct} value={overlay.correct ?? 0} step={1} integer min={0} onCommit={(correct) => set({ correct })} />
          <TimeField label={t.fields.revealAt} value={overlay.revealAt} resolved={resolved?.reveal} onCommit={(revealAt) => set({ revealAt })} />
        </>
      )}
      <SectionTitle>{useT().studio.series.styles}</SectionTitle>
      <ColorRow label={useT().studio.series.style.color} value={style.color ?? null} nullable onCommit={(color) => setStyle({ color: color ?? undefined })} />
      <ColorRow label={useT().studio.series.style.background} value={style.background ?? null} nullable onCommit={(background) => setStyle({ background })} />
      <NumberRow label={useT().studio.series.style.size} value={style.size ?? 0} min={0} step={1} onCommit={(size) => setStyle({ size: size > 0 ? size : undefined })} />
    </>
  );
}

function AudioFields({ clip, start }: { clip: AudioClip; start?: number }) {
  const t = useT().studio.episode;
  const set = (changes: Record<string, unknown>) => run('episode.update_item', { id: clip.id, changes });
  return (
    <>
      <FieldRow title={t.fields.kind}>
        <PickMenu label={t.fields.kind} value={clip.kind} placeholder="" options={(['voice', 'music', 'effect'] as const).map((k) => ({ value: k, title: t.audioKinds[k] }))} onChange={(kind) => set({ kind })} />
      </FieldRow>
      <FieldRow title={t.fields.path}>
        <div className="flex gap-1">
          <TextField label={t.fields.path} value={clip.path ?? ''} mono onCommit={(path) => set({ path: path || undefined })} />
          <button className={smallButton} aria-label={t.fields.path} onClick={async () => { const path = await pickFile(t.audioFiles, ['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac', 'opus']); if (path) await set({ path }); }}>
            <FolderOpen size={13} />
          </button>
        </div>
      </FieldRow>
      <FieldRow title={t.fields.effect}>
        <TextField label={t.fields.effect} value={clip.effect ?? ''} onCommit={(effect) => set({ effect: effect || undefined })} />
      </FieldRow>
      <TimeField label={t.fields.at} value={clip.at} resolved={start} onCommit={(at) => set({ at })} />
      <NumberRow label={t.fields.offset} value={clip.offset} min={0} onCommit={(offset) => set({ offset })} />
      <NumberRow label={t.fields.duration} value={clip.duration ?? 0} min={0} onCommit={(duration) => set({ duration: duration > 0 ? duration : undefined })} />
      <NumberRow label={t.fields.volume} value={clip.volume} min={0} max={16} step={0.01} onCommit={(volume) => set({ volume })} />
      <NumberRow label={t.fields.fadeIn} value={clip.fadeIn} min={0} onCommit={(fadeIn) => set({ fadeIn })} />
      <NumberRow label={t.fields.fadeOut} value={clip.fadeOut} min={0} onCommit={(fadeOut) => set({ fadeOut })} />
      <FieldRow title={t.fields.loop}>
        <Switch label={t.fields.loop} checked={clip.loop} onChange={(loop) => set({ loop })} />
      </FieldRow>
      {clip.kind === 'music' && (
        <FieldRow title={t.fields.duck}>
          <Switch label={t.fields.duck} checked={clip.duck !== false} onChange={(duck) => set({ duck })} />
        </FieldRow>
      )}
    </>
  );
}

function CommentFields({ comment, t: at }: { comment: StudioComment; t?: number }) {
  const t = useT().studio.episode;
  const set = (changes: Record<string, unknown>) => run('episode.update_item', { id: comment.id, changes });
  return (
    <>
      <TimeField label={t.fields.at} value={comment.at} resolved={at} onCommit={(value: TimeRef) => set({ at: value })} />
      <TextAreaRow label={t.fields.text} value={comment.text} rows={4} onCommit={(text) => set({ text })} />
      <FieldRow title={t.fields.author}>
        <TextField label={t.fields.author} value={comment.author} onCommit={(author) => set({ author })} />
      </FieldRow>
      <FieldRow title={t.fields.resolved}>
        <Switch label={t.fields.resolved} checked={comment.resolved} onChange={(resolved) => set({ resolved })} />
      </FieldRow>
    </>
  );
}

function EpisodeSettings({ docId, episode, resolved }: { docId: string; episode: Episode; resolved: ResolvedEpisode }) {
  const t = useT().studio;
  const set = (changes: Record<string, unknown>) => run('episode.set', changes);
  return (
    <>
      <p className="mb-2 text-[calc(12px*var(--font-scale))] leading-snug text-faint">{t.episode.nothingSelected}</p>
      <SectionTitle>{t.episode.settings}</SectionTitle>
      <NumberRow label={t.episode.fields.width} value={episode.width} step={2} integer min={64} max={4096} onCommit={(width) => set({ width })} />
      <NumberRow label={t.episode.fields.height} value={episode.height} step={2} integer min={64} max={4096} onCommit={(height) => set({ height })} />
      <NumberRow label={t.episode.fields.fps} value={episode.fps} step={1} integer min={1} max={120} onCommit={(fps) => set({ fps })} />
      <FieldRow title={t.episode.fields.shading}>
        <PickMenu label={t.episode.fields.shading} value={episode.shading} placeholder="" options={shadings.map((s) => ({ value: s, title: s }))} onChange={(shading) => set({ shading })} />
      </FieldRow>
      <FieldRow title={t.episode.duration}>
        <span className="tnum text-[calc(12.5px*var(--font-scale))] text-text">{t.seconds(resolved.duration)}</span>
      </FieldRow>
      {resolved.problems.length > 0 && (
        <>
          <SectionTitle>{t.episode.problems(resolved.problems.length)}</SectionTitle>
          <ul className="flex flex-col gap-1 text-[calc(11.5px*var(--font-scale))] text-[#e5484d]">
            {resolved.problems.map((p, i) => (
              <li key={i}>
                <button className="text-left hover:underline" onClick={() => select(docId, p.id)}>
                  {p.message}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <SectionTitle>{t.episode.script}</SectionTitle>
      {episode.timing.sentences.length === 0 ? (
        <p className="text-[calc(12px*var(--font-scale))] text-faint">{t.episode.noTiming}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {episode.timing.sentences.map((s, i) => (
            <li key={i}>
              <button className="w-full rounded px-1 py-0.5 text-left text-[calc(12px*var(--font-scale))] leading-snug text-text hover:bg-raised" onClick={() => setTime(docId, s.t0)}>
                <span className="tnum mr-1.5 text-faint">{i + 1}</span>
                {s.text}
                <span className="tnum ml-1.5 text-[calc(10.5px*var(--font-scale))] text-faint">{s.t0.toFixed(1)}s</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function EpisodeInspector({ docId, episode, resolved, selectedId }: { docId: string; episode: Episode; resolved: ResolvedEpisode; selectedId: string | null }) {
  const t = useT().studio;
  const found = findSelected(episode, selectedId);
  let body: ReactNode;
  if (!found) body = <EpisodeSettings docId={docId} episode={episode} resolved={resolved} />;
  else if (found.list === 'shots') body = <ShotFields key={found.item.id} shot={found.item} resolved={resolved.shots.find((s) => s.id === found.item.id)} />;
  else if (found.list === 'clips') body = <ClipFields key={found.item.id} clip={found.item} start={resolved.clips.find((c) => c.id === found.item.id)?.start} />;
  else if (found.list === 'overlays') body = <OverlayFields key={found.item.id} overlay={found.item} resolved={resolved.overlays.find((o) => o.id === found.item.id)} />;
  else if (found.list === 'audio') body = <AudioFields key={found.item.id} clip={found.item} start={resolved.audio.find((a) => a.id === found.item.id)?.start} />;
  else body = <CommentFields key={found.item.id} comment={found.item} t={resolved.comments.find((c) => c.id === found.item.id)?.t} />;
  return (
    <aside className="flex w-[19rem] shrink-0 flex-col border-l border-line bg-panel">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <h2 className="flex-1 truncate text-[calc(12.5px*var(--font-scale))] font-semibold text-text">{t.episode.inspector}</h2>
        {found && (
          <button
            title={t.delete}
            aria-label={t.delete}
            className="rounded p-1 text-dim hover:bg-raised hover:text-text"
            onClick={() => {
              select(docId, null);
              void run('episode.remove_items', { ids: [found.item.id] });
            }}
          >
            <Trash2 size={14} />
          </button>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">{body}</div>
    </aside>
  );
}
