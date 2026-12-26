// Properties panel: the parent of the active object (pick, clear, inherit scale) and the World / Local switch of its transform fields.
import { X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { selectDocState, useApp } from '../../app/store';
import { parentOf } from '../../core/hierarchy';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { PickMenu, Segmented, Switch } from '../controls';
import { clearParent, parentObjects } from './parentActions';
import type { TransformSpace } from './parentLogic';
import { setTransformSpace, useSpaceOf } from './parentUi';

/** Parts of a joined "id NUL name" option, which keeps the selector's result a list of primitives. */
const SEP = '\u0000';

/** World / Local, for an object that has a parent (any other object only has world values). */
export function TransformSpaceSwitch({ id }: { id: string }) {
  const { space } = useSpaceOf(id);
  const t = useT();
  const text = t.parenting.properties;
  return (
    <Segmented<TransformSpace>
      label={text.space}
      value={space}
      options={[
        { value: 'world', title: text.world },
        { value: 'local', title: text.local },
      ]}
      onChange={(next) => setTransformSpace(id, next)}
    />
  );
}

/** The parent field: another object of the document, or none. A cycle is refused by the command and its message shown. */
export function ParentSection({ id }: { id: string }) {
  const parentId = useApp((s) => parentOf(selectDocState(s), id)?.id ?? null);
  const inherit = useApp((s) => selectDocState(s).objects[id]?.inheritScale !== false);
  const options = useApp(
    useShallow((s) => {
      const state = selectDocState(s);
      return state.order.filter((other) => other !== id).map((other) => `${other}${SEP}${state.objects[other].name}`);
    }),
  );
  const t = useT();
  const text = t.parenting.properties;
  return (
    <div>
      <h3 className="mb-1.5 border-t border-line pt-3 text-[calc(12px*var(--font-scale))] font-semibold text-dim">{text.section}</h3>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <PickMenu
            label={text.parent}
            value={parentId}
            options={options.map((option) => {
              const [value, title] = option.split(SEP);
              return { value, title };
            })}
            placeholder={text.noParent}
            onChange={(value) => void parentObjects([id], value)}
          />
        </div>
        {parentId && (
          <button
            type="button"
            aria-label={text.clearParent}
            title={text.clearParent}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-faint ring-1 ring-line ring-inset hover:bg-raised hover:text-text"
            onClick={() => void clearParent([id])}
          >
            <X size={14} />
          </button>
        )}
      </div>
      {parentId && (
        <div className="mt-2.5 flex items-center justify-between">
          <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{text.inheritScale}</span>
          <Switch
            label={text.inheritScale}
            checked={inherit}
            onChange={(next) => void dispatch('scene.set_parent', { ids: [id], parentObjectId: parentId, inheritScale: next })}
          />
        </div>
      )}
    </div>
  );
}
