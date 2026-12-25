import { FolderOpen, Layers } from 'lucide-react';
import { selectDocState, useApp } from '../../app/store';
import { useSetLibrary } from '../../bridge/sets';
import { setLibrary } from '../../core/sets/library';
import { resolveParams } from '../../core/sets/params';
import { type SetParamDef, type SetParamValue } from '../../core/sets/types';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { Switch } from '../controls';
import { buttonClass, hintClass, Labeled, NumberField, TextField } from './fields';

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
