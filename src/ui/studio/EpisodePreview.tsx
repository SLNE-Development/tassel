// The 9:16 (or whatever the episode's size is) preview of the frame at the playhead, rendered by
// episode.preview_frame: the same pictures and overlays the final video gets.
import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { execute } from '../../app/store';
import type { Episode } from '../../core/studio/types';
import { useT } from '../../i18n';
import { useStudioUi } from './studioUi';

interface Frame {
  image: { base64: string };
  shot: { name: string; scene: string } | null;
}

export function EpisodePreview({ docId, episode }: { docId: string; episode: Episode }) {
  const t = useT().studio.episode;
  const time = useStudioUi((s) => s.time[docId] ?? 0);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const wanted = useRef<{ time: number; refresh: boolean } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const lastTick = useRef(0);

  useEffect(() => {
    const refresh = refreshTick !== lastTick.current;
    lastTick.current = refreshTick;
    wanted.current = { time, refresh: refresh || (wanted.current?.refresh ?? false) };
    const pump = async () => {
      if (busy.current || !wanted.current) return;
      const next = wanted.current;
      wanted.current = null;
      busy.current = true;
      try {
        const out = (await execute('episode.preview_frame', { time: next.time, width: 360, refreshScenes: next.refresh }, { documentId: docId })) as Frame;
        setFrame(out);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        busy.current = false;
        if (wanted.current) void pump();
      }
    };
    const timer = setTimeout(pump, 60);
    return () => clearTimeout(timer);
    // The episode object changes with every edit: the preview follows it.
  }, [docId, time, episode, refreshTick]);

  const aspect = episode.width / episode.height;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-2 p-3">
      <div className="relative max-h-full min-h-0 overflow-hidden rounded-lg bg-black shadow-pop ring-1 ring-line-strong" style={{ aspectRatio: `${aspect}`, height: '100%' }}>
        {frame && <img alt={t.preview} className="absolute inset-0 size-full object-contain" src={`data:image/png;base64,${frame.image.base64}`} />}
        {error && <p className="absolute inset-x-2 bottom-2 rounded bg-black/70 p-2 text-[calc(11px*var(--font-scale))] text-white">{t.previewFailed}: {error}</p>}
      </div>
      <div className="flex items-center gap-2 text-[calc(11.5px*var(--font-scale))] text-dim">
        <span className="truncate">{frame?.shot ? `${frame.shot.name || frame.shot.scene}` : t.noShot}</span>
        <button title={t.refresh} aria-label={t.refresh} className="rounded p-1 hover:bg-raised hover:text-text" onClick={() => setRefreshTick((n) => n + 1)}>
          <RefreshCw size={13} />
        </button>
      </div>
    </div>
  );
}
