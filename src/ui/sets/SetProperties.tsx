import { FolderOpen, KeyRound, Layers, Sparkles } from 'lucide-react';
import { useMemo } from 'react';
import { frameOf, usePlayback } from '../../app/playback';
import { selectDocState, useApp } from '../../app/store';
import { useSetLibrary } from '../../bridge/sets';
import { DEFAULT_FPS } from '../../core/animation';
import { particlesAt } from '../../core/particles/particles';
import { setLibrary } from '../../core/sets/library';
import { resolveParams } from '../../core/sets/params';
import { emitterShapes, particleKinds, type SetParamDef, type SetParamValue } from '../../core/sets/types';
import type { Vec3 } from '../../core/types';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { Switch } from '../controls';
import { buttonClass, hintClass, Labeled, NumberField, Select, TextField } from './fields';

const heading = 'mb-1.5 flex items-center gap-1.5 border-t border-line pt-3 text-[calc(12px*var(--font-scale))] font-semibold text-dim';

/** One parameter of an inclusion, edited by its type. */
function ParamField({ id, def, value }: { id: string; def: SetParamDef; value: SetParamValue }) {
  const t = useT();
  const set = (next: SetParamValue) => void dispatch('set.set_params', { id, params: { [def.name]: next } });
  if (def.type === 'boolean') {
    return (
      <div className="flex items-center justify-between">
        <span className="text-[calc(12.5px*var(--font-scale))] text-dim" title={def.description}>
          {def.name}
        </span>
        <Switch label={def.name} checked={value === true} onChange={set} />
      </div>
    );
  }
  return (
    <Labeled label={def.name}>
      {def.type === 'number' ? (
        <NumberField label={def.name} value={typeof value === 'number' ? value : Number(value) || 0} onCommit={set} />
      ) : def.type === 'list' ? (
        <TextField
          label={def.name}
          placeholder={t.sets.listHint}
          value={Array.isArray(value) ? value.join(', ') : String(value)}
          onCommit={(text) =>
            set(
              text
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            )
          }
        />
      ) : (
        <TextField label={def.name} value={String(value)} onCommit={set} />
      )}
    </Labeled>
  );
}

/** Properties of a set inclusion: which set, its parameters for this inclusion, and a way into the set. */
export function InclusionProperties({ id }: { id: string }) {
  const t = useT();
  useSetLibrary();
  const ref = useApp((s) => selectDocState(s).objects[id]?.setRef);
  if (!ref) return null;
  const loaded = setLibrary.get(ref.path);
  const defs = loaded?.state.set?.params ?? [];
  const values = resolveParams(defs, ref.params);
  const error = setLibrary.failure(ref.path);
  return (
    <div>
      <h3 className={heading}>
        <Layers size={13} strokeWidth={1.75} /> {t.sets.inclusion}
      </h3>
      <div className="flex flex-col gap-2">
        <p className="truncate text-[calc(12px*var(--font-scale))] text-faint" title={ref.path}>
          {loaded?.name ?? ref.path}
        </p>
        {!loaded && <p className={hintClass}>{error ? `${t.sets.loadError}: ${error}` : t.sets.notLoaded}</p>}
        <button className={buttonClass} onClick={() => void dispatch('set.open', { id })}>
          <FolderOpen size={13} /> {t.sets.openSet}
        </button>
        <div className="mt-1 text-[calc(12px*var(--font-scale))] font-semibold text-dim">{t.sets.parameters}</div>
        {loaded && defs.length === 0 && <p className={hintClass}>{t.sets.noParams}</p>}
        {defs.map((def) => (
          <ParamField key={def.name} id={id} def={def} value={values[def.name]} />
        ))}
      </div>
    </div>
  );
}

/** Properties of a particle object: kind, emission, motion, a rate key at the playhead, and how many are alive there. */
export function ParticleProperties({ id }: { id: string }) {
  const t = useT();
  const system = useApp((s) => selectDocState(s).objects[id]?.particles);
  const fps = useApp((s) => selectDocState(s).animation?.fps ?? DEFAULT_FPS);
  const docId = useApp((s) => s.activeDocId);
  const frame = usePlayback((p) => frameOf(docId, p));
  const alive = useMemo(() => (system ? particlesAt(system, frame, fps).length : 0), [system, frame, fps]);
  if (!system) return null;
  const set = (patch: Record<string, unknown>) => void dispatch('particles.set', { id, ...patch });
  const vec = (value: Vec3, key: 'wind' | 'size', label: string) => (
    <Labeled label={label}>
      <div className="grid grid-cols-3 gap-1">
        {value.map((v, i) => (
          <NumberField
            key={i}
            label={`${label} ${'XYZ'[i]}`}
            value={v}
            step={0.1}
            onCommit={(n) => {
              const next = [...value] as Vec3;
              next[i] = n;
              if (key === 'wind') set({ wind: next });
              else set({ emitter: { shape: system.emitter.shape, size: next } });
            }}
          />
        ))}
      </div>
    </Labeled>
  );
  return (
    <div>
      <h3 className={heading}>
        <Sparkles size={13} strokeWidth={1.75} /> {t.sets.particles}
      </h3>
      <div className="flex flex-col gap-2">
        <Labeled label={t.sets.kind}>
          <Select label={t.sets.kind} value={system.kind} options={particleKinds.map((k) => ({ value: k, title: t.sets.kinds[k] }))} onChange={(kind) => set({ kind })} />
        </Labeled>
        <div className="grid grid-cols-2 gap-1.5">
          <Labeled label={t.sets.rate}>
            <NumberField label={t.sets.rate} value={system.rate} min={0} onCommit={(rate) => set({ rate })} />
          </Labeled>
          <Labeled label={t.sets.lifetime}>
            <NumberField label={t.sets.lifetime} value={system.lifetime} min={0.01} step={0.1} onCommit={(lifetime) => set({ lifetime })} />
          </Labeled>
          <Labeled label={t.sets.size}>
            <NumberField label={t.sets.size} value={system.size} min={0.001} step={0.01} onCommit={(size) => set({ size })} />
          </Labeled>
          <Labeled label={t.sets.speed}>
            <NumberField label={t.sets.speed} value={system.speed} min={0} step={0.1} onCommit={(speed) => set({ speed })} />
          </Labeled>
          <Labeled label={t.sets.seed}>
            <NumberField label={t.sets.seed} value={system.seed} onCommit={(seed) => set({ seed: Math.round(seed) })} />
          </Labeled>
          <Labeled label={t.sets.emitter}>
            <Select label={t.sets.emitter} value={system.emitter.shape} options={emitterShapes.map((s) => ({ value: s, title: t.sets.shapes[s] }))} onChange={(shape) => set({ emitter: { shape, size: system.emitter.size } })} />
          </Labeled>
        </div>
        {vec(system.emitter.size, 'size', t.sets.emitterSize)}
        {vec(system.wind, 'wind', t.sets.wind)}
        <button className={buttonClass} onClick={() => void dispatch('particles.set_rate_key', { id, frame: Math.round(frame), rate: system.rate })}>
          <KeyRound size={13} /> {t.sets.keyRate}
        </button>
        <p className={hintClass}>
          {t.sets.rateKeys(system.rateKeys.length)} · {t.sets.alive(alive)}
        </p>
      </div>
    </div>
  );
}
