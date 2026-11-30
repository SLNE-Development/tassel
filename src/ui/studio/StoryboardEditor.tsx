// The storyboard editor: one card per sentence with its rendered picture and the script under it, to comment
// on and approve; renders the pictures, exports a contact sheet and turns an approved storyboard into an episode.
import { Check, Clapperboard, Download, Images, MessageSquare, RefreshCcw } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../../app/store';
import { useT } from '../../i18n';
import { notifyInfo, notifySuccess } from '../toast';
import { smallButton as baseButton } from './fields';

const smallButton = `${baseButton} shrink-0 whitespace-nowrap`;
import { pickSavePath, run } from './studioUi';

export function StoryboardEditor({ docId }: { docId: string }) {
  const tt = useT();
  const t = tt.studio.storyboard;
  const storyboard = useApp((s) => s.docs[docId]?.state.storyboard);
  const name = useApp((s) => s.docs[docId]?.name ?? '');
  // The first open episode is where "take from episode" takes the plan from.
  const sourceId = useApp((s) => s.docOrder.find((id) => s.docs[id].state.episode) ?? null);
  const sourceName = useApp((s) => (sourceId ? s.docs[sourceId]?.name : undefined));
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{ sentence: number; text: string } | null>(null);
  if (!storyboard) return null;
  const sentences = storyboard.episode.timing.sentences;
  const approved = storyboard.frames.filter((f) => f.approved).length;
  const aspect = storyboard.episode.width / storyboard.episode.height;

  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-ink">
      <div className="flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-panel px-2">
        <button
          className={smallButton}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await run('storyboard.render', {});
            setBusy(false);
          }}
        >
          <Images size={13} /> {t.render}
        </button>
        <button
          className={smallButton}
          onClick={() => {
            if (!sourceId) return notifyInfo(t.syncHint);
            void run('storyboard.sync', { fromEpisode: sourceId });
          }}
          title={sourceName}
        >
          <RefreshCcw size={13} /> {t.sync}
        </button>
        <button className={smallButton} onClick={() => run('storyboard.approve', {})}>
          <Check size={13} /> {t.approveAll}
        </button>
        <button
          className={smallButton}
          onClick={async () => {
            const path = await pickSavePath(t.sheetFile, 'png', `${name} Kontaktbogen`);
            if (!path) return;
            const out = await run<{ path: string }>('storyboard.export_sheet', { path });
            if (out) notifySuccess(t.exported(out.path));
          }}
        >
          <Download size={13} /> {t.exportSheet}
        </button>
        <span className="flex-1" />
        <span className={`rounded-full px-2 py-0.5 text-[calc(11.5px*var(--font-scale))] ${storyboard.status === 'approved' ? 'bg-[#2fb344]/20 text-[#5fd47a]' : 'bg-raised text-dim'}`}>
          {t.status[storyboard.status]} · {t.count(approved, storyboard.frames.length)}
        </span>
        <button className={`${smallButton} border-accent text-accent`} disabled={storyboard.status !== 'approved'} onClick={() => run('storyboard.to_episode', {})}>
          <Clapperboard size={13} /> {t.toEpisode}
        </button>
      </div>
      {storyboard.frames.length === 0 ? (
        <p className="m-auto max-w-sm text-center text-[calc(13px*var(--font-scale))] text-dim">{t.noFrames}</p>
      ) : (
        <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3 overflow-y-auto p-3">
          {storyboard.frames.map((frame) => (
            <article key={frame.sentence} className={`flex flex-col overflow-hidden rounded-lg border bg-panel ${frame.approved ? 'border-[#2fb344]' : 'border-line'}`}>
              <div className="relative bg-black" style={{ aspectRatio: `${aspect}` }}>
                {frame.image ? (
                  <img alt={t.sentence(frame.sentence)} className="absolute inset-0 size-full object-cover" src={`data:image/png;base64,${frame.image}`} />
                ) : (
                  <span className="absolute inset-0 flex items-center justify-center text-[calc(11px*var(--font-scale))] text-faint">{t.noImage}</span>
                )}
                <span className="absolute top-1 left-1 rounded bg-black/70 px-1.5 text-[calc(11px*var(--font-scale))] font-semibold text-white">{frame.sentence}</span>
              </div>
              <div className="flex flex-1 flex-col gap-1.5 p-2">
                <p className="text-[calc(12px*var(--font-scale))] leading-snug text-text">{sentences[frame.sentence - 1]?.text}</p>
                {frame.comments.map((c) => (
                  <p key={c.id} className="rounded bg-raised px-1.5 py-1 text-[calc(11px*var(--font-scale))] text-dim">
                    <b>{c.author}:</b> {c.text}
                  </p>
                ))}
                {draft?.sentence === frame.sentence && (
                  <textarea
                    autoFocus
                    aria-label={t.commentPrompt}
                    placeholder={t.commentPrompt}
                    className="rounded-md bg-ink p-1.5 text-[calc(12px*var(--font-scale))] text-text ring-1 ring-line outline-none focus:ring-accent"
                    value={draft.text}
                    onChange={(e) => setDraft({ sentence: frame.sentence, text: e.currentTarget.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setDraft(null);
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        if (draft.text.trim()) void run('storyboard.comment', { sentence: frame.sentence, text: draft.text.trim(), author: 'user' });
                        setDraft(null);
                      }
                    }}
                    onBlur={() => setDraft(null)}
                  />
                )}
                <div className="mt-auto flex gap-1">
                  <button className={`${smallButton} flex-1`} onClick={() => run('storyboard.approve', { sentences: [frame.sentence], approved: !frame.approved })}>
                    <Check size={13} /> {frame.approved ? t.approved : t.approve}
                  </button>
                  <button className={smallButton} aria-label={t.comment} title={t.comment} onClick={() => setDraft({ sentence: frame.sentence, text: '' })}>
                    <MessageSquare size={13} />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
