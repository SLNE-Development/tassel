import { Eraser, LoaderCircle, Play } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { execute } from '../../app/store';
import { getT, useT } from '../../i18n';
import { Segmented } from '../controls';
import { inputClass, labelClass, primaryButton } from '../projects/dialogParts';
import { Tip } from '../Tip';
import { appendConsole, useAgentToolsUi } from './agentToolsStore';

const iconButton = 'flex size-6.5 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';
const levelColor = { log: 'text-text', info: 'text-dim', warn: 'text-accent', error: 'text-danger' } as const;

/** Runs the editor's script (script.run, so it is one undo step); the console shows the output as it comes. */
export async function runPanelScript(): Promise<void> {
  const ui = useAgentToolsUi.getState();
  if (ui.running) return;
  const t = getT().agentTools.scripts;
  let args: unknown = null;
  if (ui.args.trim()) {
    try {
      args = JSON.parse(ui.args);
    } catch {
      appendConsole({ level: 'error', text: t.argsInvalid });
      return;
    }
  }
  useAgentToolsUi.setState({ running: true });
  try {
    const result = (await execute('script.run', { language: ui.language, code: ui.code, args })) as { result: unknown; commands: number; objectsAdded: number; durationMs: number };
    if (result.result !== null && result.result !== undefined) appendConsole({ level: 'info', text: `${t.result}: ${JSON.stringify(result.result)}` });
    appendConsole({ level: 'info', text: t.done(result.commands, result.objectsAdded, result.durationMs) });
  } catch (error) {
    appendConsole({ level: 'error', text: `${t.failed}: ${error instanceof Error ? error.message : String(error)}` });
  } finally {
    useAgentToolsUi.setState({ running: false });
  }
}

/** The script editor: code, language, arguments, Run, and the console (also fed by scripts an agent runs). */
export function ScriptPanel() {
  const t = useT().agentTools.scripts;
  const { code, language, args, running, lines } = useAgentToolsUi();
  const consoleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    consoleRef.current?.scrollTo({ top: consoleRef.current.scrollHeight });
  }, [lines.length]);

  return (
    <aside aria-label={t.title} className="flex min-h-0 min-w-0 flex-col border-l border-line bg-panel">
      <header className="flex h-8 shrink-0 items-center gap-2 pr-1.5 pl-3">
        <h2 className="text-[calc(12px*var(--font-scale))] font-semibold text-dim">{t.title}</h2>
        <div className="ml-auto w-28">
          <Segmented
            label={t.language}
            value={language}
            options={[
              { value: 'js', title: 'JS' },
              { value: 'python', title: 'Python' },
            ]}
            onChange={(next) => useAgentToolsUi.setState({ language: next })}
          />
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 px-2 pb-2">
        <textarea
          aria-label={t.title}
          spellCheck={false}
          value={code}
          onChange={(e) => useAgentToolsUi.setState({ code: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void runPanelScript();
            }
            // Tab indents instead of leaving the editor.
            if (e.key === 'Tab' && !e.shiftKey) {
              e.preventDefault();
              const el = e.currentTarget;
              const { selectionStart: start, selectionEnd: end } = el;
              const next = `${code.slice(0, start)}  ${code.slice(end)}`;
              useAgentToolsUi.setState({ code: next });
              requestAnimationFrame(() => el.setSelectionRange(start + 2, start + 2));
            }
          }}
          className="min-h-24 flex-[3] resize-none rounded-md bg-ink p-2 font-mono text-[calc(12px*var(--font-scale))] leading-relaxed text-text ring-1 ring-line ring-inset outline-none focus:ring-accent"
          title={t.help}
        />
        <label className={`${labelClass} flex items-center gap-2`}>
          <span className="shrink-0">{t.args}</span>
          <input className={`${inputClass} font-mono`} value={args} placeholder="null" onChange={(e) => useAgentToolsUi.setState({ args: e.target.value })} />
        </label>
        <div className="flex items-center gap-1.5">
          <button className={`${primaryButton} flex items-center gap-1.5`} disabled={running} onClick={() => void runPanelScript()}>
            {running ? <LoaderCircle size={14} className="animate-spin" /> : <Play size={14} strokeWidth={2} />}
            {running ? t.running : t.run}
          </button>
          <Tip label={t.clear}>
            <button aria-label={t.clear} className={`${iconButton} ml-auto`} onClick={() => useAgentToolsUi.setState({ lines: [] })}>
              <Eraser size={14} strokeWidth={1.75} />
            </button>
          </Tip>
        </div>
        <div
          ref={consoleRef}
          role="log"
          aria-label={t.console}
          className="min-h-16 flex-[2] overflow-y-auto rounded-md bg-ink p-2 font-mono text-[calc(11.5px*var(--font-scale))] leading-snug ring-1 ring-line ring-inset select-text"
        >
          {lines.length === 0 ? (
            <p className="text-faint">{t.empty}</p>
          ) : (
            lines.map((line, i) => (
              <div key={i} className={`break-words whitespace-pre-wrap ${levelColor[line.level]}`}>
                {line.text}
              </div>
            ))
          )}
        </div>
      </div>
    </aside>
  );
}
