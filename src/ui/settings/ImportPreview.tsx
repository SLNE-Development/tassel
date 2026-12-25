import { Check, TriangleAlert } from 'lucide-react';
import type { Dictionary } from '../../i18n';
import { useT } from '../../i18n';
import { fieldsOf, settings } from './registry';
import type { ImportPlan, PartPlan, PlanNote } from './transfer';

/** The name of a field in the plan: the label of the setting that has it, else the field itself. */
function fieldLabel(part: PartPlan, field: string, t: Dictionary): string {
  if (part.id === 'updates') return field === 'channel' ? t.updates.channel : t.updates.checkOnStart;
  const store = part.id === 'local' ? 'local' : 'preferences';
  const def = settings.find((s) => s.store === store && fieldsOf(s).includes(field));
  return def ? def.label(t) : field;
}

function shown(value: string, t: Dictionary): string {
  if (value === 'true') return t.settings.on;
  if (value === 'false') return t.settings.off;
  const plain = value.replace(/^"|"$/g, '');
  return plain.length > 36 ? `${plain.slice(0, 35)}…` : plain || '–';
}

function noteText(note: PlanNote, t: Dictionary): string {
  const s = t.settings;
  switch (note.kind) {
    case 'ignored':
      return s.noteIgnored(note.names.join(', '));
    case 'paths':
      return s.notePaths(note.names.join(', '));
    case 'added':
      return s.noteAdded(s.lists[note.field as keyof typeof s.lists] ?? note.field, note.count);
    case 'commands':
      return s.noteCommands(note.count);
    case 'skippedCommands':
      return s.noteSkippedCommands(note.skipped.map((c) => `${c.title} (${s.skipReasons[c.reason]})`).join(', '));
    case 'keys':
      return s.noteKeys(note.count, note.preset ? t.shortcuts.presets[note.preset as keyof typeof t.shortcuts.presets] : null);
    case 'skippedKeys':
      return s.noteSkippedKeys(note.names.join(', '));
    case 'layouts':
      return s.noteLayouts(note.saved, note.areas.length);
    case 'lost':
      return s.noteLost(note.count);
  }
}

/** What an import would change, part by part; parts that do not validate are named and skipped. */
export function ImportPreview({ plan }: { plan: ImportPlan }) {
  const t = useT();
  const s = t.settings;
  const parts = plan.parts.filter((part) => part.status !== 'absent');
  if (parts.length === 0) return <p>{s.importNothing}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {parts.map((part) => (
        <li key={part.id} data-part={part.id}>
          <div className="flex items-center gap-1.5 font-medium text-text">
            {part.status === 'valid' ? <Check size={14} className="text-ok" /> : <TriangleAlert size={14} className="text-danger" />}
            {s.parts[part.id]}
            <span className={`text-[calc(12px*var(--font-scale))] font-normal ${part.status === 'valid' ? 'text-faint' : 'text-danger'}`}>
              {part.status === 'valid' ? (part.changes.length === 0 && part.notes.length === 0 ? s.partNoChange : '') : s.partInvalid}
            </span>
          </div>
          {part.status === 'invalid' && <p className="mt-0.5 text-[calc(12px*var(--font-scale))] text-danger">{part.problem}</p>}
          {part.changes.length > 0 && (
            <ul className="mt-1 flex flex-col gap-0.5 text-[calc(12.5px*var(--font-scale))]">
              {part.changes.map((change) => (
                <li key={change.field} className="flex flex-wrap gap-x-1.5">
                  <span className="text-dim">{fieldLabel(part, change.field, t)}:</span>
                  <span className="tnum text-faint line-through">{shown(change.from, t)}</span>
                  <span className="tnum text-text">{shown(change.to, t)}</span>
                </li>
              ))}
            </ul>
          )}
          {part.notes.map((note, i) => (
            <p key={i} className="mt-0.5 text-[calc(12px*var(--font-scale))] text-faint">
              {noteText(note, t)}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}
