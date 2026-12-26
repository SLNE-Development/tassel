// The bones of an armature in the outliner: listed below its row, as a tree by parent bone, collapsible. A click selects
// the bone (and enters pose mode from object mode). The rows are no "data-row" rows of the object tree: they are not
// dragged or renamed there, and the arrow keys of the tree skip them; they have their own keys.
import { Bone as BoneIcon, ChevronRight } from 'lucide-react';
import { memo, useMemo, type KeyboardEvent } from 'react';
import { create } from 'zustand';
import { selectDocState, useApp } from '../../app/store';
import { useT } from '../../i18n';
import { boneRows } from './rigLogic';
import { clickBone } from './rigCommands';

const INDENT = 16;
const PAD = 10;

/** Which armatures have their bone list folded (by object id); not in the document, so not undoable. */
export const useBoneList = create<{ folded: Readonly<Record<string, boolean>> }>(() => ({ folded: {} }));

const setFolded = (id: string, folded: boolean): void => useBoneList.setState((s) => ({ folded: { ...s.folded, [id]: folded } }));

/** Arrow keys move between the bone rows of a list, Enter and Space select. */
function onBoneKey(e: KeyboardEvent<HTMLDivElement>, select: (additive: boolean) => void): void {
  if (e.target !== e.currentTarget) return;
  const list = e.currentTarget.parentElement;
  const rows = list ? Array.from(list.querySelectorAll<HTMLElement>('[data-bone-row]')) : [];
  const at = rows.indexOf(e.currentTarget);
  if (e.key === 'Enter' || e.key === ' ') select(e.ctrlKey || e.metaKey || e.shiftKey);
  else if (e.key === 'ArrowDown') rows[Math.min(rows.length - 1, at + 1)]?.focus();
  else if (e.key === 'ArrowUp') rows[Math.max(0, at - 1)]?.focus();
  else return;
  e.preventDefault();
}

/** The bone rows of armature object `id` at `depth` (the depth of its own row), or nothing for any other object. */
export const ArmatureBones = memo(function ArmatureBones({ id, depth }: { id: string; depth: number }) {
  const bones = useApp((s) => selectDocState(s).objects[id]?.armature?.bones);
  const rig = useApp((s) => selectDocState(s).rig);
  const folded = useBoneList((s) => Boolean(s.folded[id]));
  const rows = useMemo(() => (bones ? boneRows(bones) : []), [bones]);
  const t = useT().rig.outliner;
  if (!bones || bones.length === 0) return null;
  const here = rig?.objectId === id ? rig : undefined;
  const tabStopId = here?.activeBone && rows.some((r) => r.id === here.activeBone) ? here.activeBone : rows[0]?.id;
  return (
    <div role="group" aria-label={t.list(bones.length)} className="flex flex-col gap-px">
      <button
        type="button"
        aria-expanded={!folded}
        aria-label={folded ? t.expand : t.collapse}
        className="flex h-6 shrink-0 items-center gap-1 rounded-md pr-1 text-left text-[calc(12px*var(--font-scale))] text-faint hover:bg-raised hover:text-text"
        style={{ paddingLeft: PAD + (depth + 1) * INDENT - 2 }}
        onClick={() => setFolded(id, !folded)}
      >
        <ChevronRight size={12} strokeWidth={2} className={`shrink-0 transition-transform duration-100 motion-reduce:transition-none ${folded ? '' : 'rotate-90'}`} />
        <span className="min-w-0 truncate">{t.list(bones.length)}</span>
      </button>
      {!folded &&
        rows.map((row) => {
          const selected = here?.bones.includes(row.id) ?? false;
          const active = here?.activeBone === row.id;
          const select = (additive: boolean) => void clickBone(id, row.id, additive);
          // The tab stop of the list: the active bone, else the first row.
          const stop = row.id === tabStopId;
          return (
            <div
              key={`${id}:${row.id}`}
              role="treeitem"
              data-bone-row=""
              data-bone-id={row.id}
              aria-label={t.row(row.name)}
              aria-selected={selected}
              aria-level={depth + 2 + row.depth}
              tabIndex={stop ? 0 : -1}
              style={{ paddingLeft: PAD + (depth + 2 + row.depth) * INDENT }}
              className={`group relative flex h-6 shrink-0 cursor-pointer items-center gap-2 rounded-md pr-1 text-[calc(12.5px*var(--font-scale))] outline-offset-[-2px] ${
                active ? 'bg-accent/16 text-text' : selected ? 'bg-accent/8 text-text' : 'text-dim hover:bg-raised hover:text-text'
              }`}
              onClick={(e) => select(e.ctrlKey || e.metaKey || e.shiftKey)}
              onKeyDown={(e) => onBoneKey(e, select)}
            >
              {active && <span aria-hidden className="absolute top-1 bottom-1 left-0 w-0.5 rounded-full bg-accent" />}
              <BoneIcon size={12} strokeWidth={1.75} className={`shrink-0 ${selected ? 'text-accent' : 'text-faint'}`} />
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
            </div>
          );
        })}
    </div>
  );
});
