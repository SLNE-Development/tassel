// The two dialogs commands need when they are started by a shortcut or from the palette: the form for a
// command's parameters (which also saves own commands) and the result of a query.
import { Dialog } from '@base-ui/react/dialog';
import { Plus, X } from 'lucide-react';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { commandsById } from '../../core/commands';
import { commandTitle, useT } from '../../i18n';
import { notifyError, notifyInfo } from '../toast';
import { openSettings } from '../uiStore';
import { useCommandDialogs, type FormRequest } from './dialogs';
import { runGuarded } from './guards';
import { addOwnCommand, updateOwnCommand, useOwnCommands } from './ownCommands';
import { buildParams, draftsOf, fieldsOf, validateParams, type Draft, type Field, type ParamIssue } from './params';

const input = 'h-8 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset focus:ring-accent';
const button = 'h-8 shrink-0 rounded-md px-3.5 text-[calc(13px*var(--font-scale))] font-medium';
const primary = `${button} bg-accent text-accent-ink hover:brightness-110`;
const quiet = `${button} text-dim ring-1 ring-line ring-inset hover:bg-raised hover:text-text`;

function Frame({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const t = useT();
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup className="anim-pop fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100%-2rem)] w-[min(34rem,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border border-line-strong bg-overlay shadow-pop outline-none">
          <header className="flex shrink-0 items-center border-b border-line py-2.5 pr-2.5 pl-5">
            <Dialog.Title className="min-w-0 truncate font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{title}</Dialog.Title>
            <Dialog.Close aria-label={t.common.close} className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text">
              <X size={15} strokeWidth={1.75} />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Control({ field, label, draft, onChange }: { field: Field; label: string; draft: Draft | undefined; onChange(draft: Draft): void }) {
  const t = useT().shortcuts.form;
  if (field.kind === 'boolean' || field.kind === 'enum') {
    const options = field.kind === 'enum' ? field.options.map((o) => [String(o), String(o)]) : [['true', t.yes], ['false', t.no]];
    return (
      <select aria-label={label} className={input} value={(draft as string) ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t.unset}</option>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    );
  }
  if (field.kind === 'string' && field.multiline) {
    return <textarea aria-label={label} rows={5} spellCheck={false} className={`${input} h-auto py-1.5 font-mono`} value={(draft as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
  }
  if (field.kind === 'number' || field.kind === 'string') {
    // Not type="number": the browser hands unreadable text on as empty, which would count as left out.
    return <input aria-label={label} className={input} type="text" inputMode={field.kind === 'number' ? 'decimal' : undefined} value={(draft as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
  }
  if (field.kind === 'vec3') {
    const parts = (draft as string[]) ?? ['', '', ''];
    return (
      <span className="flex gap-1">
        {['X', 'Y', 'Z'].map((axis, i) => (
          <input key={axis} aria-label={`${label} ${axis}`} placeholder={axis} className={input} type="text" inputMode="decimal" value={parts[i] ?? ''} onChange={(e) => onChange(parts.map((p, j) => (j === i ? e.target.value : p)))} />
        ))}
      </span>
    );
  }
  if (field.kind === 'object') {
    const record = (draft ?? {}) as Record<string, Draft>;
    return (
      <span className="flex flex-col gap-1.5 border-l border-line pl-2.5">
        {field.fields.map((child) => (
          <Row key={child.name} field={child} draft={record[child.name]} onChange={(next) => onChange({ ...record, [child.name]: next })} />
        ))}
      </span>
    );
  }
  if (field.kind === 'list') {
    const items = (draft ?? []) as Draft[];
    return (
      <span className="flex flex-col gap-1">
        {items.map((item, i) => (
          <span key={i} className="flex gap-1">
            <Control field={field.item} label={`${label} ${i + 1}`} draft={item} onChange={(next) => onChange(items.map((p, j) => (j === i ? next : p)))} />
            <button type="button" aria-label={t.removeItem} title={t.removeItem} className={quiet} onClick={() => onChange(items.filter((_, j) => j !== i))}>
              <X size={12} />
            </button>
          </span>
        ))}
        <button type="button" className={`${quiet} flex items-center gap-1.5 self-start`} onClick={() => onChange([...items, ''])}>
          <Plus size={12} />
          {t.addItem}
        </button>
      </span>
    );
  }
  return <textarea aria-label={label} placeholder={t.json} rows={3} spellCheck={false} className={`${input} h-auto py-1.5 font-mono`} value={(draft as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

function Row({ field, draft, onChange, issues = [] }: { field: Field; draft: Draft | undefined; onChange(draft: Draft): void; issues?: ParamIssue[] }) {
  const t = useT().shortcuts.form;
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-start gap-2">
      <span className="truncate pt-1.5 text-[calc(12.5px*var(--font-scale))] text-dim" title={field.description}>
        {field.name}
        {field.required && (
          <span className="text-danger" title={t.required}>
            {' '}
            *
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        {draft === null ? null : <Control field={field} label={field.name} draft={draft} onChange={onChange} />}
        {field.nullable && (
          <label className="flex items-center gap-1.5 py-1 text-[calc(12px*var(--font-scale))] text-dim">
            <input type="checkbox" aria-label={`${field.name}: ${t.none}`} checked={draft === null} onChange={(e) => onChange(e.target.checked ? null : undefined!)} />
            {t.none}
          </label>
        )}
        {issues.map((issue) => (
          <span key={`${issue.path} ${issue.message}`} role="alert" className="text-[calc(11.5px*var(--font-scale))] text-danger">
            {issue.path !== field.name && `${issue.path}: `}
            {issue.message}
          </span>
        ))}
      </span>
    </div>
  );
}

function FormDialog({ request }: { request: FormRequest }) {
  const t = useT();
  const def = commandsById.get(request.commandId)!;
  const fields = useMemo(() => fieldsOf(request.commandId), [request.commandId]);
  // Editing an own command starts from what it holds.
  const editing = useOwnCommands.getState().commands.find((c) => c.id === request.editId);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => (editing ? draftsOf(fields, editing.params) : {}));
  const [name, setName] = useState(() => editing?.title ?? commandTitle(def));
  // What no longer fits the command is shown at once, with the values that saving would drop.
  const [issues, setIssues] = useState<ParamIssue[]>(() => {
    if (!editing) return [];
    const gone = Object.keys(editing.params).filter((name) => !fields.some((f) => f.name === name));
    const check = validateParams(editing.command, editing.params);
    return [
      ...gone.map((name) => ({ path: '', message: t.shortcuts.form.dropped(name) })),
      ...(check.ok ? [] : check.issues.filter((i) => !gone.includes(i.path))),
    ];
  });
  const [busy, setBusy] = useState(false);

  const close = () => {
    useCommandDialogs.setState({ form: null });
    if (request.fromKeymap) openSettings('shortcuts');
  };

  /** The parameters, or null after showing what is wrong. */
  const collect = (): Record<string, unknown> | null => {
    let params: Record<string, unknown>;
    try {
      params = buildParams(fields, drafts);
    } catch {
      setIssues([{ path: '', message: t.shortcuts.form.badJson }]);
      return null;
    }
    const check = validateParams(request.commandId, params);
    setIssues(check.ok ? [] : check.issues);
    return check.ok ? params : null;
  };

  const run = (event: FormEvent) => {
    event.preventDefault();
    if (editing?.disabled) return;
    const params = collect();
    if (!params) return;
    setBusy(true);
    // The form keeps what was entered until the command has succeeded.
    const done = () => {
      if (useCommandDialogs.getState().form === request) useCommandDialogs.setState({ form: null });
    };
    void runGuarded(request.commandId, params, done)
      .catch(notifyError)
      .finally(() => setBusy(false));
  };

  const save = () => {
    if (!name.trim()) return setIssues([{ path: '', message: t.shortcuts.form.nameMissing }]);
    const params = collect();
    if (!params) return;
    try {
      if (editing) updateOwnCommand(editing.id, name, params);
      else addOwnCommand(name, request.commandId, params);
    } catch (error) {
      return notifyError(error);
    }
    if (editing) notifyInfo(t.shortcuts.form.updated, editing.disabled ? t.shortcuts.form.updatedDisabled : undefined);
    else notifyInfo(t.shortcuts.form.saved, t.shortcuts.form.savedHint);
    close();
  };

  const rootOf = (issue: ParamIssue) => issue.path.split('.')[0];
  const general = issues.filter((i) => !fields.some((f) => f.name === rootOf(i)));

  return (
    <Frame title={commandTitle(def)} close={close}>
      <form className="flex min-h-0 flex-col" onSubmit={run} noValidate>
        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-5 py-3">
          {fields.length === 0 && <p className="text-[calc(12.5px*var(--font-scale))] text-faint">{t.shortcuts.form.empty}</p>}
          {fields.map((field) => (
            <Row
              key={field.name}
              field={field}
              draft={drafts[field.name]}
              issues={issues.filter((i) => rootOf(i) === field.name)}
              onChange={(next) => setDrafts((all) => ({ ...all, [field.name]: next }))}
            />
          ))}
          {general.map((issue) => (
            <p key={`${issue.path} ${issue.message}`} role="alert" className="text-[calc(12px*var(--font-scale))] text-danger">
              {issue.path && `${issue.path}: `}
              {issue.message}
            </p>
          ))}
        </div>
        <footer className="flex shrink-0 flex-col gap-2 border-t border-line px-5 py-3">
          <div className="flex gap-2">
            <input aria-label={t.shortcuts.form.name} className={input} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
            <button type="button" className={quiet} onClick={save}>
              {editing ? t.shortcuts.form.update : t.shortcuts.form.save}
            </button>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className={`${button} mr-auto text-dim hover:bg-raised hover:text-text`} onClick={close}>
              {t.dialogs.cancel}
            </button>
            {/* An imported command does not run before the user has enabled it in the list. */}
            {!editing?.disabled && (
              <button type="submit" disabled={busy} className={`${primary} disabled:opacity-50`}>
                {t.shortcuts.form.run}
              </button>
            )}
          </div>
        </footer>
      </form>
    </Frame>
  );
}

/** Long strings (pictures and files as base64) would freeze the view. */
const shorten = (_key: string, value: unknown) => (typeof value === 'string' && value.length > 200 ? `${value.slice(0, 60)}... (${value.length})` : value);

function ResultDialog({ title, value }: { title: string; value: unknown }) {
  const t = useT().shortcuts.result;
  const [copied, setCopied] = useState(false);
  const image = (value as { image?: { mimeType?: string; base64?: string } } | null)?.image;
  const text = JSON.stringify(value, shorten, 2) ?? '';
  return (
    <Frame title={title} close={() => useCommandDialogs.setState({ result: null })}>
      <div className="flex min-h-0 flex-col gap-2 overflow-auto px-5 py-3">
        {image?.base64 && <img alt={title} src={`data:${image.mimeType};base64,${image.base64}`} className="max-h-72 self-center object-contain" />}
        <pre className="max-h-[50vh] overflow-auto rounded-md bg-ink p-2.5 font-mono text-[calc(11.5px*var(--font-scale))] text-text select-text">{text}</pre>
      </div>
      <footer className="flex shrink-0 justify-end border-t border-line px-5 py-3">
        <button className={quiet} onClick={() => void navigator.clipboard.writeText(JSON.stringify(value, null, 2)).then(() => setCopied(true), notifyError)}>
          {copied ? t.copied : t.copy}
        </button>
      </footer>
    </Frame>
  );
}

export function CommandDialogs() {
  const form = useCommandDialogs((s) => s.form);
  const result = useCommandDialogs((s) => s.result);
  return (
    <>
      {/* A command that no longer exists has no form. */}
      {form && commandsById.has(form.commandId) && <FormDialog key={`${form.commandId}:${form.editId ?? ''}`} request={form} />}
      {result && <ResultDialog key={result.title} title={result.title} value={result.value} />}
    </>
  );
}
