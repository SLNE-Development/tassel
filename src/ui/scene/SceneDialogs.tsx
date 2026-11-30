// Dialogs of the asset tools: scatter (with preview and seed dice) and "replace by another asset".
import { Dialog } from '@base-ui/react/dialog';
import { Dices, Eye, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { execute, selectDocState, useApp } from '../../app/store';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { PickMenu, Segmented, Switch } from '../controls';
import { notifyError, notifySuccess } from '../toast';
import { setTool, useSceneUi, viewportTools } from './sceneUi';

const labelClass = 'text-[calc(12.5px*var(--font-scale))] text-dim';
const inputClass =
  'h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent';
const buttonBase = 'h-8 rounded-md px-3.5 text-[calc(13px*var(--font-scale))] font-medium';
const quietButton = `${buttonBase} text-dim hover:bg-raised hover:text-text`;
const primaryButton = `${buttonBase} bg-accent text-accent-ink hover:brightness-110 disabled:opacity-50`;
const iconButton = 'flex size-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';

/** The exclusion words the dialog offers as switches (scatter `exclude`). */
const EXCLUDES = ['water', 'roads', 'buildings', 'bridges', 'sport'] as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className={labelClass}>{label}</span>
      <div className="flex min-h-7 min-w-0 items-center justify-end gap-2">{children}</div>
    </>
  );
}

function Shell({ open, title, onClose, children }: { open: boolean; title: string; onClose(): void; children: ReactNode }) {
  const t = useT();
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup className="anim-pop fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100%-2rem)] w-[min(32rem,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border border-line-strong bg-overlay shadow-pop outline-none">
          <header className="flex shrink-0 items-center border-b border-line py-2.5 pr-2.5 pl-5">
            <Dialog.Title className="font-display text-[calc(15px*var(--font-scale))] font-semibold text-text">{title}</Dialog.Title>
            <Dialog.Close aria-label={t.common.close} className="ml-auto flex size-7 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text">
              <X size={15} strokeWidth={1.75} />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface ScatterForm {
  assets: { asset: string; weight: number }[];
  area: string;
  mode: 'count' | 'density';
  count: number;
  density: number;
  minDistance: number | null;
  scaleMin: number;
  scaleMax: number;
  randomRotation: boolean;
  exclude: Record<string, boolean>;
  extraExclude: string;
  seed: number;
  name: string;
}

const newSeed = () => Math.floor(Math.random() * 1_000_000);

function ScatterBody({ onDone }: { onDone(): void }) {
  const t = useT();
  const assetDefs = useApp(useShallow((s) => Object.values(selectDocState(s).assets ?? {})));
  const areaDefs = useApp(useShallow((s) => Object.values(selectDocState(s).areas ?? {})));
  const assets = useMemo(() => assetDefs.map((a) => ({ value: a.id, title: a.name })), [assetDefs]);
  const areas = useMemo(
    () => areaDefs.map((a) => ({ value: a.id, title: `${a.name}${a.kind ? ` (${t.prefabs.areaKinds[a.kind as keyof typeof t.prefabs.areaKinds] ?? a.kind})` : ''}` })),
    [areaDefs, t],
  );
  const [form, setForm] = useState<ScatterForm>(() => ({
    assets: assets.length > 0 ? [{ asset: assets[0].value, weight: 1 }] : [],
    area: areas[0]?.value ?? '',
    mode: 'count',
    count: 500,
    density: 0.05,
    minDistance: null,
    scaleMin: 0.8,
    scaleMax: 1.2,
    randomRotation: true,
    exclude: { water: true, roads: true, buildings: true, bridges: true, sport: true },
    extraExclude: '',
    seed: newSeed(),
    name: '',
  }));
  const [preview, setPreview] = useState<{ count: number; requested: number; warnings?: string[] } | null>(null);
  const set = (patch: Partial<ScatterForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setPreview(null);
  };
  // The preview crosses go when the dialog closes.
  useEffect(() => () => viewportTools()?.setPreviewPoints([]), []);

  const params = (dryRun: boolean) => ({
    assets: form.assets.filter((a) => a.asset),
    area: form.area,
    ...(form.mode === 'count' ? { count: Math.max(1, Math.round(form.count)) } : { density: form.density }),
    ...(form.minDistance !== null && form.minDistance > 0 ? { minDistance: form.minDistance } : {}),
    scale: [Math.min(form.scaleMin, form.scaleMax), Math.max(form.scaleMin, form.scaleMax)],
    randomRotation: form.randomRotation,
    exclude: [
      ...EXCLUDES.filter((e) => form.exclude[e]),
      ...form.extraExclude
        .split(',')
        .map((e) => e.trim())
        .filter(Boolean),
    ],
    seed: form.seed,
    ...(form.name.trim() ? { name: form.name.trim() } : {}),
    dryRun,
  });

  const runPreview = async () => {
    try {
      const result = (await execute('scatter', params(true))) as { count: number; requested: number; points: [number, number][]; warnings?: string[] };
      viewportTools()?.setPreviewPoints(result.points);
      setPreview(result);
    } catch (error) {
      notifyError(error);
    }
  };

  const scatter = async () => {
    try {
      const result = (await execute('scatter', params(false))) as { count: number };
      viewportTools()?.setPreviewPoints([]);
      notifySuccess(t.prefabs.scattered(result.count));
      onDone();
    } catch (error) {
      notifyError(error);
    }
  };

  const ready = form.assets.some((a) => a.asset) && form.area !== '';
  return (
    <>
      <div className="grid min-h-0 grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5 overflow-y-auto px-5 py-4">
        <span className={`${labelClass} self-start pt-1.5`}>{t.prefabs.scatterAssets}</span>
        <div className="flex min-w-0 flex-col gap-1.5">
          {form.assets.map((entry, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <PickMenu label={t.prefabs.asset} value={entry.asset} options={assets} placeholder={t.prefabs.pickAsset} onChange={(asset) => set({ assets: form.assets.map((a, n) => (n === i ? { ...a, asset } : a)) })} />
              </div>
              <input
                type="number"
                min={0}
                step={0.5}
                aria-label={t.prefabs.weight}
                title={t.prefabs.weight}
                className={`${inputClass} w-16`}
                value={entry.weight}
                onChange={(e) => set({ assets: form.assets.map((a, n) => (n === i ? { ...a, weight: Math.max(0, Number(e.currentTarget.value) || 0) } : a)) })}
              />
              <button aria-label={t.prefabs.delete} className={iconButton} onClick={() => set({ assets: form.assets.filter((_, n) => n !== i) })}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <button className="flex h-7 items-center gap-1.5 self-start rounded-md px-2 text-[calc(12.5px*var(--font-scale))] text-dim hover:bg-raised hover:text-text" onClick={() => set({ assets: [...form.assets, { asset: assets[0]?.value ?? '', weight: 1 }] })}>
            <Plus size={14} /> {t.prefabs.addAsset}
          </button>
          {assets.length === 0 && <p className="text-[calc(12px*var(--font-scale))] text-faint">{t.prefabs.noAssetsForScatter}</p>}
        </div>

        <Row label={t.prefabs.area}>
          <div className="min-w-0 flex-1">
            <PickMenu label={t.prefabs.area} value={form.area || null} options={areas} placeholder={t.prefabs.pickArea} onChange={(area) => set({ area })} />
          </div>
          <button
            className="h-7 shrink-0 rounded-md px-2 text-[calc(12px*var(--font-scale))] text-text ring-1 ring-line-strong ring-inset hover:bg-raised"
            onClick={() => {
              onDone();
              setTool('area');
            }}
          >
            {t.prefabs.drawArea}
          </button>
        </Row>

        <Row label={t.prefabs.amount}>
          <Segmented
            label={t.prefabs.amount}
            value={form.mode}
            options={[
              { value: 'count', title: t.prefabs.count },
              { value: 'density', title: t.prefabs.density },
            ]}
            onChange={(mode) => set({ mode })}
          />
          {form.mode === 'count' ? (
            <input type="number" min={1} aria-label={t.prefabs.count} className={`${inputClass} w-24`} value={form.count} onChange={(e) => set({ count: Number(e.currentTarget.value) || 1 })} />
          ) : (
            <input type="number" min={0.0001} step={0.01} aria-label={t.prefabs.density} className={`${inputClass} w-24`} value={form.density} onChange={(e) => set({ density: Number(e.currentTarget.value) || 0.01 })} />
          )}
        </Row>
        <Row label={t.prefabs.minDistance}>
          <input
            type="number"
            min={0}
            step={0.5}
            placeholder={t.prefabs.auto}
            aria-label={t.prefabs.minDistance}
            className={`${inputClass} w-24`}
            value={form.minDistance ?? ''}
            onChange={(e) => set({ minDistance: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}
          />
        </Row>
        <Row label={t.prefabs.scale}>
          <input type="number" min={0.01} step={0.1} aria-label={t.prefabs.scaleMin} className={`${inputClass} w-20`} value={form.scaleMin} onChange={(e) => set({ scaleMin: Number(e.currentTarget.value) || 1 })} />
          <span className="text-faint">–</span>
          <input type="number" min={0.01} step={0.1} aria-label={t.prefabs.scaleMax} className={`${inputClass} w-20`} value={form.scaleMax} onChange={(e) => set({ scaleMax: Number(e.currentTarget.value) || 1 })} />
        </Row>
        <Row label={t.prefabs.randomRotation}>
          <Switch label={t.prefabs.randomRotation} checked={form.randomRotation} onChange={(randomRotation) => set({ randomRotation })} />
        </Row>
        <span className={`${labelClass} self-start pt-1`}>{t.prefabs.exclude}</span>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap justify-end gap-x-3 gap-y-1.5">
            {EXCLUDES.map((word) => (
              <label key={word} className="flex items-center gap-1.5 text-[calc(12.5px*var(--font-scale))] text-dim">
                <Switch label={t.prefabs.excludeWords[word]} checked={form.exclude[word] ?? false} onChange={(on) => set({ exclude: { ...form.exclude, [word]: on } })} />
                {t.prefabs.excludeWords[word]}
              </label>
            ))}
          </div>
          <input aria-label={t.prefabs.excludeMore} placeholder={t.prefabs.excludeMore} className={inputClass} value={form.extraExclude} onChange={(e) => set({ extraExclude: e.currentTarget.value })} />
        </div>
        <Row label={t.prefabs.seed}>
          <input type="number" aria-label={t.prefabs.seed} className={`${inputClass} w-28`} value={form.seed} onChange={(e) => set({ seed: Number(e.currentTarget.value) || 0 })} />
          <button aria-label={t.prefabs.dice} title={t.prefabs.dice} className={iconButton} onClick={() => set({ seed: newSeed() })}>
            <Dices size={15} />
          </button>
        </Row>
        <Row label={t.prefabs.setName}>
          <input aria-label={t.prefabs.setName} placeholder={t.prefabs.setNamePlaceholder} className={inputClass} value={form.name} onChange={(e) => set({ name: e.currentTarget.value })} />
        </Row>
        {preview && (
          <p role="status" className="col-span-2 rounded-md bg-ink px-2.5 py-1.5 text-[calc(12px*var(--font-scale))] leading-snug text-dim ring-1 ring-line ring-inset">
            {t.prefabs.previewResult(preview.count, preview.requested)}
            {preview.warnings?.map((w) => (
              <span key={w} className="mt-1 block text-faint">
                {w}
              </span>
            ))}
          </p>
        )}
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-5 py-3">
        <button className={`${quietButton} mr-auto flex items-center gap-1.5`} disabled={!ready} onClick={() => void runPreview()}>
          <Eye size={14} /> {t.prefabs.preview}
        </button>
        <button className={primaryButton} disabled={!ready} onClick={() => void scatter()}>
          {t.prefabs.runScatter}
        </button>
      </footer>
    </>
  );
}

function ScatterDialog() {
  const open = useSceneUi((s) => s.scatterOpen);
  const t = useT();
  const close = () => useSceneUi.setState({ scatterOpen: false });
  return (
    <Shell open={open} title={t.prefabs.scatterTitle} onClose={close}>
      {open && <ScatterBody onDone={close} />}
    </Shell>
  );
}

function ReplaceDialog() {
  const from = useSceneUi((s) => s.replaceFrom);
  const t = useT();
  const name = useApp((s) => (from ? selectDocState(s).assets?.[from]?.name : undefined));
  const all = useApp(useShallow((s) => Object.values(selectDocState(s).assets ?? {})));
  const others = useMemo(() => all.filter((a) => a.id !== from).map((a) => ({ value: a.id, title: a.name })), [all, from]);
  const [to, setTo] = useState<string | null>(null);
  const [onlySelected, setOnlySelected] = useState(false);
  const close = () => {
    useSceneUi.setState({ replaceFrom: null });
    setTo(null);
  };
  return (
    <Shell open={from !== null && name !== undefined} title={t.prefabs.replaceTitle} onClose={close}>
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-[calc(13px*var(--font-scale))] text-dim">{t.prefabs.replaceText(name ?? '')}</p>
        <PickMenu label={t.prefabs.asset} value={to} options={others} placeholder={t.prefabs.pickAsset} onChange={setTo} />
        <label className="flex items-center gap-2 text-[calc(12.5px*var(--font-scale))] text-dim">
          <Switch label={t.prefabs.onlySelected} checked={onlySelected} onChange={setOnlySelected} />
          {t.prefabs.onlySelected}
        </label>
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">
        <button className={quietButton} onClick={close}>
          {t.dialogs.cancel}
        </button>
        <button
          className={primaryButton}
          disabled={!to}
          onClick={() => {
            const ids = onlySelected ? selectDocState(useApp.getState()).selection : undefined;
            void dispatch('asset.replace', { from, to, ...(ids ? { ids } : {}) });
            close();
          }}
        >
          {t.prefabs.replace}
        </button>
      </footer>
    </Shell>
  );
}

/** Mounted once in the app shell. */
export function SceneDialogs() {
  return (
    <>
      <ScatterDialog />
      <ReplaceDialog />
    </>
  );
}
