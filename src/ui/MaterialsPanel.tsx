import { Copy, PaintBucket, Plus, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { selectDocState, useApp } from '../app/store';
import type { Material } from '../core/types';
import { useT } from '../i18n';
import { assignMaterial, createMaterial, deleteMaterial, duplicateMaterial, MATERIAL_MIME, shownMaterialId, showMaterial, useMaterialFocus } from './materialsUi';
import { Tip } from './Tip';
import { notifyError } from './toast';

const headerButton = 'flex size-6 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';
/** A button that cannot act now stays a button (aria-disabled, not `disabled`), so that its tooltip can still be read. */
const off = (enabled: boolean) => (enabled ? '' : 'cursor-default text-faint/50 hover:bg-transparent hover:text-faint/50');

function Swatch({ material, shown, users }: { material: Material; shown: boolean; users: number }) {
  const t = useT();
  const w = t.workbench.materials;
  const assign = () => {
    if (selectDocState(useApp.getState()).selection.length === 0) notifyError(new Error(w.noSelection));
    else void assignMaterial(material.id);
  };
  return (
    <Tip label={`${material.name}, ${t.materials.usedBy(users)}`}>
      <button
        draggable
        aria-label={w.swatchTip(material.name)}
        aria-pressed={shown}
        className="group flex w-full min-w-0 flex-col items-center gap-1 rounded-md p-0.5 outline-offset-1"
        onClick={() => showMaterial(material.id)}
        onDoubleClick={assign}
        onDragStart={(event) => {
          event.dataTransfer.setData(MATERIAL_MIME, material.id);
          event.dataTransfer.effectAllowed = 'copy';
        }}
      >
        <span
          aria-hidden
          className={`h-12 w-full rounded-md ring-inset ${shown ? 'ring-2 ring-accent' : 'ring-1 ring-line-strong group-hover:ring-faint'}`}
          style={{ background: material.baseColor }}
        />
        <span className={`w-full truncate text-center text-[calc(12px*var(--font-scale))] ${shown ? 'text-text' : 'text-dim'}`}>{material.name}</span>
      </button>
    </Tip>
  );
}

/** Every material of the document as a swatch: click shows it in the material tab, double click or the button assigns it to the selection, a swatch can be dragged onto an object. */
export function MaterialsPanel() {
  const materials = useApp((s) => selectDocState(s).materials);
  // How many objects use each material: a small record that only changes when a material is (un)assigned, not on every scrub.
  const users = useApp(
    useShallow((s) => {
      const counts: Record<string, number> = {};
      for (const obj of Object.values(selectDocState(s).objects)) if (obj.materialId) counts[obj.materialId] = (counts[obj.materialId] ?? 0) + 1;
      return counts;
    }),
  );
  const hasSelection = useApp((s) => selectDocState(s).selection.length > 0);
  const focus = useMaterialFocus();
  const shownId = useApp((s) => shownMaterialId(selectDocState(s), focus));
  const t = useT();
  const w = t.workbench.materials;
  const sorted = useMemo(() => Object.values(materials).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), [materials]);
  const shown = shownId !== null;
  const canAssign = shown && hasSelection;
  return (
    <section aria-label={t.workbench.panels.materials} className="flex min-h-0 min-w-0 flex-col border-t border-line">
      {/* In the panel, not in the tab strip: next to two tabs of a narrow column they would push the second one out of sight. */}
      <div role="group" aria-label={t.workbench.panels.materials} className="flex shrink-0 items-center gap-0.5 px-2 pt-2">
        <Tip label={!hasSelection ? w.noSelection : shownId ? w.assignToSelection(materials[shownId].name) : w.assign}>
          <button
            aria-label={w.assign}
            // Not `disabled`, so the tooltip can still say why.
            aria-disabled={!canAssign}
            className={`${headerButton} ${off(canAssign)}`}
            onClick={() => canAssign && void assignMaterial(shownId)}
          >
            <PaintBucket size={14} strokeWidth={1.75} />
          </button>
        </Tip>
        <Tip label={w.new}>
          <button aria-label={w.new} className={headerButton} onClick={() => void createMaterial()}>
            <Plus size={15} strokeWidth={1.75} />
          </button>
        </Tip>
        <Tip label={w.duplicate}>
          <button aria-label={w.duplicate} aria-disabled={!shown} className={`${headerButton} ${off(shown)}`} onClick={() => shownId && void duplicateMaterial(shownId)}>
            <Copy size={14} strokeWidth={1.75} />
          </button>
        </Tip>
        <Tip label={w.delete}>
          <button aria-label={w.delete} aria-disabled={!shown} className={`${headerButton} ${off(shown)}`} onClick={() => shownId && deleteMaterial(shownId)}>
            <Trash2 size={14} strokeWidth={1.75} />
          </button>
        </Tip>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {sorted.length === 0 ? (
          <p className="px-3 pt-2 text-[calc(12.5px*var(--font-scale))] leading-relaxed text-faint">{w.empty}</p>
        ) : (
          <ul aria-label={w.list} className="grid grid-cols-[repeat(auto-fill,minmax(60px,1fr))] gap-2 px-2.5 pt-1.5 pb-2.5">
            {sorted.map((material) => (
              <li key={material.id} className="min-w-0">
                <Swatch material={material} shown={material.id === shownId} users={users[material.id] ?? 0} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
