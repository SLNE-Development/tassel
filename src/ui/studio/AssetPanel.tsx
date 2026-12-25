// The asset generator panel: pick a model kind, set its parameters with sliders, generate it as a group.
import { Building2, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { GENERATORS, generatorKinds, type GeneratorKind } from '../../core/studio/generators';
import { useT } from '../../i18n';
import { PickMenu } from '../controls';
import { notifySuccess } from '../toast';
import { ColorRow, FieldRow, smallButton } from './fields';
import { run } from './studioUi';

/** A moved parameter slider. The value is read now: React may run the updater after currentTarget is cleared. */
export function sliderMoved(
  event: { currentTarget: { value: string } | null },
  key: string,
  setValues: (update: (values: Record<string, number | string>) => Record<string, number | string>) => void,
): void {
  const next = Number(event.currentTarget!.value);
  setValues((values) => ({ ...values, [key]: next }));
}

export function AssetPanel() {
  const tt = useT();
  const t = tt.studio.asset;
  const [kind, setKind] = useState<GeneratorKind>('einfamilienhaus');
  const [values, setValues] = useState<Record<string, number | string>>({});
  const def = GENERATORS[kind];
  const value = (key: string, fallback: number | string) => values[key] ?? fallback;

  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <Building2 size={14} className="text-dim" />
        <h2 className="flex-1 truncate text-[calc(12.5px*var(--font-scale))] font-semibold text-text">{t.title}</h2>
        <button title={t.reset} aria-label={t.reset} className="rounded p-1 text-dim hover:bg-raised hover:text-text" onClick={() => setValues({})}>
          <RotateCcw size={13} />
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        <FieldRow title={t.kind}>
          <PickMenu<GeneratorKind>
            label={t.kind}
            value={kind}
            placeholder={t.kinds[kind]}
            options={generatorKinds.map((k) => ({ value: k, title: t.kinds[k] }))}
            onChange={(k) => {
              setKind(k);
              setValues({});
            }}
          />
        </FieldRow>
        {def.params.map((param) => {
          const v = Number(value(param.key, param.default));
          return (
            <FieldRow key={param.key} title={t.params[param.key] ?? param.label}>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  aria-label={t.params[param.key] ?? param.label}
                  className="min-w-0 flex-1 accent-[var(--accent)]"
                  min={param.min}
                  max={param.max}
                  step={param.step}
                  value={v}
                  onChange={(e) => sliderMoved(e, param.key, setValues)}
                />
                <span className="tnum w-10 shrink-0 text-right text-[calc(11.5px*var(--font-scale))] text-dim">{Number.isInteger(v) ? v : v.toFixed(2)}</span>
              </div>
            </FieldRow>
          );
        })}
        {def.colors.map((color) => (
          <ColorRow key={color.key} label={t.params[color.key] ?? color.label} value={String(value(color.key, color.default))} onCommit={(c) => c && setValues((s) => ({ ...s, [color.key]: c.slice(0, 7) }))} />
        ))}
        <button
          className={`${smallButton} mt-2 border-accent text-accent`}
          onClick={async () => {
            const out = await run<{ objects: number }>('asset.generate', { kind, params: values });
            if (out) notifySuccess(t.generated(out.objects));
          }}
        >
          {t.generate}
        </button>
      </div>
    </section>
  );
}
