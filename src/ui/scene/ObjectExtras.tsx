// Properties panel sections of the asset tools: the asset an object places (with material overrides), the
// instances of an instance set, and the object's metadata.
import { Brush, Eraser, FolderOpen, Lasso, MousePointerClick, Package, Replace, Trash2, Unlink, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { selectDocState, useApp } from '../../app/store';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { PickMenu } from '../controls';
import { useLiveEdit } from '../live';
import { openAsset } from '../loadDocument';
import { metaChange, parseMetaValue } from '../metaValue';
import { toggleTool, useSceneUi } from './sceneUi';

const headingClass = 'mb-1.5 border-t border-line pt-3 text-[calc(12px*var(--font-scale))] font-semibold text-dim';
const inputClass =
  'h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent';
const chipButton = 'flex h-7 items-center gap-1.5 rounded-md px-2 text-[calc(12px*var(--font-scale))] text-text ring-1 ring-line-strong ring-inset hover:bg-raised disabled:opacity-40';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className={headingClass}>{title}</h3>
      {children}
    </div>
  );
}

/**
 * Colour picker of an asset part's override. React's onChange fires for every step of a drag in the
 * picker; each step replaces the previous one (LiveEdit), so a drag is one undo step and leaves one
 * material. The native `change` event marks the end of the drag.
 */
function OverrideColor({ label, onPreview }: { label: string; onPreview(color: string): Record<string, unknown> }) {
  const live = useLiveEdit();
  const picker = useRef<HTMLInputElement>(null);
  const end = useRef(live.end);
  end.current = live.end;
  useEffect(() => {
    const input = picker.current;
    if (!input) return;
    const onEnd = () => {
      end.current();
      // The picker's input would swallow the next shortcut (undo!).
      input.blur();
    };
    input.addEventListener('change', onEnd);
    return () => input.removeEventListener('change', onEnd);
  }, []);
  return (
    <input
      ref={picker}
      type="color"
      aria-label={label}
      className="size-7 shrink-0 cursor-pointer rounded bg-transparent"
      onChange={(e) => live.scrub('asset.set_overrides', onPreview(e.currentTarget.value))}
    />
  );
}

function AssetSection({ id }: { id: string }) {
  const t = useT();
  const ref = useApp((s) => selectDocState(s).objects[id]?.asset);
  const asset = useApp((s) => (ref ? selectDocState(s).assets?.[ref.id] : undefined));
  const materialDefs = useApp(useShallow((s) => Object.values(selectDocState(s).materials)));
  const materials = useMemo(() => materialDefs.map((m) => ({ value: m.id, title: m.name })), [materialDefs]);
  const isSet = useApp((s) => selectDocState(s).objects[id]?.instances !== undefined);
  if (!ref || !asset) return null;
  const setOverride = (part: string, materialId: string | null) => {
    const next = { ...ref.overrides };
    if (materialId === null) delete next[part];
    else next[part] = materialId;
    void dispatch('asset.set_overrides', { ids: [id], overrides: Object.keys(next).length > 0 ? next : null });
  };
  return (
    <Section title={t.prefabs.asset}>
      <div className="mb-2 flex items-center gap-2 text-[calc(12.5px*var(--font-scale))]">
        <Package size={14} className="shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate text-text" title={asset.path ?? undefined}>
          {asset.name}
        </span>
        <span className="shrink-0 text-faint">r{asset.revision}</span>
      </div>
      <div className="mb-2 flex flex-wrap gap-1.5">
        <button className={chipButton} onClick={() => void openAsset(asset.id)}>
          <FolderOpen size={13} /> {t.prefabs.open}
        </button>
        <button className={chipButton} onClick={() => void dispatch('asset.select_instances', { asset: asset.id })}>
          <MousePointerClick size={13} /> {t.prefabs.selectInstances}
        </button>
        <button className={chipButton} onClick={() => useSceneUi.setState({ replaceFrom: asset.id })}>
          <Replace size={13} /> {t.prefabs.replaceWith}
        </button>
        {!isSet && (
          <button className={chipButton} onClick={() => void dispatch('asset.unlink', { ids: [id] })}>
            <Unlink size={13} /> {t.prefabs.unlink}
          </button>
        )}
      </div>
      <div className="mb-1 text-[calc(12px*var(--font-scale))] text-faint">{t.prefabs.overrides}</div>
      <div className="flex flex-col gap-1">
        {asset.parts.map((part) => {
          const override = ref.overrides?.[part.name] ?? null;
          return (
            <div key={part.name} className="grid grid-cols-[minmax(0,5rem)_minmax(0,1fr)_auto] items-center gap-1.5">
              <span className="truncate text-[calc(12px*var(--font-scale))] text-dim" title={part.name}>
                {part.name}
              </span>
              <PickMenu label={part.name} value={override} options={materials} placeholder={t.prefabs.ownMaterial} onChange={(m) => setOverride(part.name, m)} />
              <OverrideColor label={t.prefabs.overrideColor(part.name)} onPreview={(color) => ({ ids: [id], overrides: { ...ref.overrides, [part.name]: color } })} />
              {override && (
                <button aria-label={t.prefabs.clearOverride} className="col-start-3 text-faint hover:text-text" onClick={() => setOverride(part.name, null)}>
                  <X size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function InstanceSection({ id }: { id: string }) {
  const t = useT();
  const counts = useApp(
    useShallow((s) => {
      const set = selectDocState(s).objects[id]?.instances;
      if (!set) return null;
      return [set.items.length, set.selected?.length ?? 0, set.items.filter((i) => i.visible === false).length, Object.keys(set.tracks ?? {}).length] as const;
    }),
  );
  const tool = useSceneUi((s) => s.tool);
  if (!counts) return null;
  const [total, selected, hidden, animated] = counts;
  const toolButton = (name: 'brush' | 'erase' | 'lasso', icon: ReactNode, title: string) => (
    <button className={`${chipButton} ${tool === name ? 'bg-accent/15 ring-accent' : ''}`} aria-pressed={tool === name} onClick={() => toggleTool(name)}>
      {icon} {title}
    </button>
  );
  return (
    <Section title={t.prefabs.instanceSet}>
      <dl className="mb-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[calc(12.5px*var(--font-scale))]">
        {(
          [
            [t.prefabs.total, total],
            [t.prefabs.selectedCount, selected],
            [t.prefabs.hiddenCount, hidden],
            [t.prefabs.animatedCount, animated],
          ] as const
        ).map(([title, n]) => (
          <div key={title} className="flex items-baseline justify-between">
            <dt className="text-dim">{title}</dt>
            <dd className="tnum text-text">{n.toLocaleString(t.locale)}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-1.5">
        {toolButton('brush', <Brush size={13} />, t.prefabs.brush)}
        {toolButton('erase', <Eraser size={13} />, t.prefabs.erase)}
        {toolButton('lasso', <Lasso size={13} />, t.prefabs.lasso)}
        <button className={chipButton} disabled={selected === 0} onClick={() => void dispatch('instances.set', { set: id, selected: true, visible: false })}>
          {t.prefabs.hideSelected}
        </button>
        <button className={chipButton} disabled={hidden === 0} onClick={() => void dispatch('instances.set', { set: id, visible: true })}>
          {t.prefabs.showAll}
        </button>
        <button className={chipButton} disabled={selected === 0} onClick={() => void dispatch('instances.remove', { set: id, selected: true })}>
          <Trash2 size={13} /> {t.prefabs.removeSelected}
        </button>
      </div>
    </Section>
  );
}

function MetaSection({ id }: { id: string }) {
  const t = useT();
  const meta = useApp((s) => selectDocState(s).objects[id]?.meta);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const add = () => {
    const k = key.trim();
    if (!k) return;
    void dispatch('scene.set_meta', { ids: [id], meta: { [k]: parseMetaValue(value) } });
    setKey('');
    setValue('');
  };
  const entries = Object.entries(meta ?? {});
  return (
    <Section title={t.prefabs.metadata}>
      {entries.length === 0 && <p className="mb-1.5 text-[calc(12px*var(--font-scale))] text-faint">{t.prefabs.noMeta}</p>}
      <div className="flex flex-col gap-1">
        {entries.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)_auto] items-center gap-1.5">
            <span className="truncate text-[calc(12px*var(--font-scale))] text-dim" title={k}>
              {k}
            </span>
            <input
              key={`${k}=${String(v)}`}
              aria-label={k}
              defaultValue={String(v)}
              className={inputClass}
              onBlur={(e) => {
                const change = metaChange(e.currentTarget.value, v);
                if (change) void dispatch('scene.set_meta', { ids: [id], meta: { [k]: change.value } });
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
            <button aria-label={t.prefabs.removeKey(k)} className="flex size-6 items-center justify-center rounded text-faint hover:bg-raised hover:text-text" onClick={() => void dispatch('scene.set_meta', { ids: [id], meta: { [k]: null } })}>
              <X size={13} />
            </button>
          </div>
        ))}
        <div className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)_auto] items-center gap-1.5">
          <input aria-label={t.prefabs.metaKey} placeholder={t.prefabs.metaKey} className={inputClass} value={key} onChange={(e) => setKey(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <input aria-label={t.prefabs.metaValue} placeholder={t.prefabs.metaValue} className={inputClass} value={value} onChange={(e) => setValue(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <button className="h-7 rounded-md px-2 text-[calc(12px*var(--font-scale))] text-text ring-1 ring-line-strong ring-inset hover:bg-raised disabled:opacity-40" disabled={!key.trim()} onClick={add}>
            {t.prefabs.add}
          </button>
        </div>
      </div>
    </Section>
  );
}

/** Asset, instance set and metadata sections of the Properties panel for one object. */
export function ObjectExtras({ id }: { id: string }) {
  return (
    <>
      <AssetSection id={id} />
      <InstanceSection id={id} />
      <MetaSection id={id} />
    </>
  );
}
