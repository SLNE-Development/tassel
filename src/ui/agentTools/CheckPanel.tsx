import { CircleAlert, LoaderCircle, ScanSearch } from 'lucide-react';
import { execute, useApp } from '../../app/store';
import { checkRules, type CheckRule, type Finding } from '../../core/agent/checks';
import { useT } from '../../i18n';
import { primaryButton } from '../projects/dialogParts';
import { notifyError } from '../toast';
import { findingsFor, useAgentToolsUi } from './agentToolsStore';

/** Runs scene.check with the rules chosen in the panel; the result arrives through the check event. */
export async function runSceneCheck(): Promise<void> {
  const { rules, checking } = useAgentToolsUi.getState();
  if (checking || rules.length === 0) return;
  useAgentToolsUi.setState({ checking: true });
  try {
    await execute('scene.check', { rules });
  } catch (error) {
    notifyError(error);
  } finally {
    useAgentToolsUi.setState({ checking: false });
  }
}

/** Frames a finding: the camera of the finding, and the object selected. */
export function showFinding(finding: Finding): void {
  void execute('scene.select', { ids: [finding.objectId] })
    .then(() => execute('view.set_camera', { position: finding.camera.position, target: finding.camera.target }))
    .catch(notifyError);
}

function toggleRule(rule: CheckRule) {
  useAgentToolsUi.setState((s) => ({ rules: s.rules.includes(rule) ? s.rules.filter((r) => r !== rule) : checkRules.filter((r) => r === rule || s.rules.includes(r)) }));
}

/** The scene check panel: rules to run, and the findings; clicking one frames it in the viewport. */
export function CheckPanel() {
  const t = useT().agentTools.checks;
  const ui = useAgentToolsUi();
  const activeDocId = useApp((s) => s.activeDocId);
  const { rules, checking } = ui;
  const { findings, total } = findingsFor(ui, activeDocId);
  return (
    <aside aria-label={t.title} className="flex min-h-0 min-w-0 flex-col border-l border-line bg-panel">
      <header className="flex h-8 shrink-0 items-center pr-1.5 pl-3">
        <h2 className="text-[calc(12px*var(--font-scale))] font-semibold text-dim">{t.title}</h2>
      </header>
      <div className="flex shrink-0 flex-wrap gap-1 px-2 pb-2">
        {checkRules.map((rule) => {
          const on = rules.includes(rule);
          return (
            <button
              key={rule}
              aria-pressed={on}
              onClick={() => toggleRule(rule)}
              className={`h-6 rounded-full px-2.5 text-[calc(11.5px*var(--font-scale))] ring-1 ring-inset ${on ? 'bg-accent/16 text-text ring-accent/50' : 'text-dim ring-line hover:text-text'}`}
            >
              {t.rules[rule]}
            </button>
          );
        })}
        <button className={`${primaryButton} ml-auto flex h-6 items-center gap-1.5 px-2.5`} disabled={checking || rules.length === 0} onClick={() => void runSceneCheck()}>
          {checking ? <LoaderCircle size={13} className="animate-spin" /> : <ScanSearch size={13} strokeWidth={2} />}
          {checking ? t.running : t.run}
        </button>
      </div>
      <div role="list" aria-label={t.title} className="min-h-0 flex-1 overflow-y-auto border-t border-line px-1.5 py-1.5">
        {findings === null ? (
          <p className="px-2 py-1 text-[calc(12px*var(--font-scale))] leading-relaxed text-faint">{t.notRun}</p>
        ) : findings.length === 0 ? (
          <p className="px-2 py-1 text-[calc(12px*var(--font-scale))] text-faint">{t.none}</p>
        ) : (
          findings.map((finding, i) => (
            <button
              key={i}
              role="listitem"
              title={`${finding.message}\n${t.frameHint}`}
              onClick={() => showFinding(finding)}
              className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-raised"
            >
              <CircleAlert size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-accent" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[calc(12.5px*var(--font-scale))] text-text">
                  {finding.name}
                  {finding.otherName ? <span className="text-faint"> · {finding.otherName}</span> : null}
                </span>
                <span className="block truncate text-[calc(11px*var(--font-scale))] text-faint">
                  {t.rules[finding.rule]} · {finding.position.map((v) => v.toFixed(1)).join(', ')}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
      {findings !== null && (
        <footer className="flex h-6 shrink-0 items-center border-t border-line px-3 text-[calc(11px*var(--font-scale))] text-faint">{t.count(findings.length, total)}</footer>
      )}
    </aside>
  );
}
