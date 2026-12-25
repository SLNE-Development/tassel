// Outliner additions of the asset tools: icons for placed assets and instance sets, expandable instance lists,
// the metadata filter, and the asset entries of the context menu.
import { ContextMenu } from '@base-ui/react/context-menu';
import { Box, Boxes, ChevronRight, Eye, EyeOff, FolderOpen, MousePointerClick, Package, Replace, Search, X, type LucideIcon } from 'lucide-react';
import { memo } from 'react';
import { selectDocState, useApp } from '../../app/store';
import { matchesWhere, parseMetaSelector } from '../../core/meta';
import type { DocState } from '../../core/types';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { itemClass, MenuSeparator } from '../menu';
import { notifyError } from '../toast';
import { useSceneUi } from './sceneUi';

/** Instances listed per expanded set (the rest is summed up). */
const MAX_LISTED = 200;

/** The icon of an object row: a box, a package for a placed asset, boxes for an instance set. */
export function ObjectKindIcon({ id, selected, visible }: { id: string; selected: boolean; visible: boolean }) {
  const kind = useApp((s) => {
    const obj = selectDocState(s).objects[id];
    return obj?.instances ? 'set' : obj?.asset ? 'asset' : 'plain';
  });
  const expanded = useSceneUi((s) => Boolean(s.expandedSets[id]));
  const t = useT();
  const Icon = kind === 'set' ? Boxes : kind === 'asset' ? Package : Box;
  const className = `shrink-0 ${selected ? 'text-selection-ink' : kind === 'plain' ? 'text-faint' : 'text-accent/70'} ${visible ? '' : 'opacity-40'}`;
  if (kind !== 'set') return <Icon size={14} strokeWidth={1.75} className={className} />;
  return (
    <>
      <button
        tabIndex={-1}
        aria-label={expanded ? t.prefabs.collapseSet : t.prefabs.expandSet}
        className="-mr-1.5 -ml-1 flex size-4.5 shrink-0 items-center justify-center rounded text-faint hover:bg-line-strong hover:text-text"
        onClick={(e) => {
          e.stopPropagation();
          useSceneUi.setState((s) => ({ expandedSets: { ...s.expandedSets, [id]: !expanded } }));
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <ChevronRight size={13} strokeWidth={2} className={expanded ? 'rotate-90' : ''} />
      </button>
      <Icon size={14} strokeWidth={1.75} className={className} />
    </>
  );
}

/** The instances of an expanded instance set, below its row. */
export const InstanceChildren = memo(function InstanceChildren({ id, depth }: { id: string; depth: number }) {
  const expanded = useSceneUi((s) => Boolean(s.expandedSets[id]));
  const set = useApp((s) => (expanded ? selectDocState(s).objects[id]?.instances : undefined));
  const t = useT();
  if (!expanded || !set) return null;
  const selected = new Set(set.selected ?? []);
  const shown = set.items.slice(0, MAX_LISTED);
  return (
    <div role="group" className="flex flex-col gap-px">
      {shown.map((item) => {
        const visible = item.visible !== false;
        const on = selected.has(item.id);
        return (
          <div
            key={item.id}
            className={`group flex h-6 shrink-0 cursor-pointer items-center gap-2 rounded-md pr-1 text-[calc(12px*var(--font-scale))] ${on ? 'bg-selection/60 text-selection-ink' : 'text-dim hover:bg-raised hover:text-text'}`}
            style={{ paddingLeft: 10 + (depth + 1) * 16 + 4 }}
            onClick={(e) => void dispatch('instances.select', { set: id, where: { id: item.id }, mode: e.ctrlKey || e.metaKey || e.shiftKey ? (on ? 'remove' : 'add') : 'replace' })}
          >
            <span className={`size-1.5 shrink-0 rounded-full ${on ? 'bg-accent' : 'bg-line-strong'}`} />
            <span className={`min-w-0 flex-1 truncate ${visible ? '' : 'text-faint'}`}>{item.id}</span>
            <button
              aria-label={visible ? t.outliner.hide(item.id) : t.outliner.show(item.id)}
              className={`flex size-5 shrink-0 items-center justify-center rounded hover:bg-line-strong ${visible ? 'text-faint opacity-0 group-hover:opacity-100' : 'text-dim'}`}
              onClick={(e) => {
                e.stopPropagation();
                void dispatch('instances.set', { set: id, ids: [item.id], visible: !visible });
              }}
            >
              {visible ? <Eye size={12} /> : <EyeOff size={12} />}
            </button>
          </div>
        );
      })}
      {set.items.length > MAX_LISTED && (
        <div className="py-0.5 text-[calc(11.5px*var(--font-scale))] text-faint" style={{ paddingLeft: 10 + (depth + 1) * 16 + 4 }}>
          {t.prefabs.more(set.items.length - MAX_LISTED)}
        </div>
      )}
    </div>
  );
});

/**
 * The objects the outliner filter lets through, or null without a filter. `key=value` (several with commas,
 * globs allowed) filters by metadata; any other text matches names and metadata values.
 */
export function filteredObjects(state: DocState, filter: string): Set<string> | null {
  const text = filter.trim();
  if (!text) return null;
  if (text.includes('=') || text.startsWith('@meta:')) {
    try {
      const where = parseMetaSelector(text.replace(/^@meta:/, ''));
      return new Set(state.order.filter((id) => matchesWhere(state.objects[id].meta, where)));
    } catch {
      return new Set();
    }
  }
  const needle = text.toLowerCase();
  return new Set(
    state.order.filter((id) => {
      const obj = state.objects[id];
      return obj.name.toLowerCase().includes(needle) || Object.values(obj.meta ?? {}).some((v) => String(v).toLowerCase().includes(needle));
    }),
  );
}

/** The filter field in the outliner header. */
export function OutlinerFilter() {
  const filter = useSceneUi((s) => s.outlinerFilter);
  const t = useT();
  return (
    <div className="relative mx-1.5 mb-1.5">
      <Search size={12} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-faint" />
      <input
        type="text"
        aria-label={t.prefabs.filter}
        placeholder={t.prefabs.filter}
        className="h-6.5 w-full min-w-0 rounded-md bg-ink pr-[24px] pl-[26px] text-[calc(12px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent"
        value={filter}
        onChange={(e) => useSceneUi.setState({ outlinerFilter: e.currentTarget.value })}
        onKeyDown={(e) => {
          if (e.key === 'Escape') useSceneUi.setState({ outlinerFilter: '' });
          e.stopPropagation();
        }}
      />
      {filter && (
        <button aria-label={t.prefabs.filterClear} className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded text-faint hover:text-text" onClick={() => useSceneUi.setState({ outlinerFilter: '' })}>
          <X size={12} />
        </button>
      )}
    </div>
  );
}

function Item({ icon: Icon, title, disabled, onClick }: { icon: LucideIcon; title: string; disabled?: boolean; onClick(): unknown }) {
  return (
    <ContextMenu.Item className={itemClass} disabled={disabled} onClick={() => Promise.resolve(onClick()).catch(notifyError)}>
      <span className="flex w-4 shrink-0 justify-center">
        <Icon size={15} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 truncate">{title}</span>
    </ContextMenu.Item>
  );
}

/** "Asset öffnen", "Alle Instanzen auswählen", "Durch anderes Asset ersetzen" for an object that places an asset. */
export function AssetContextItems({ id }: { id: string }) {
  const assetId = useApp((s) => selectDocState(s).objects[id]?.asset?.id);
  const t = useT();
  if (!assetId) return null;
  return (
    <>
      <MenuSeparator />
      <Item icon={FolderOpen} title={t.prefabs.open} onClick={() => dispatch('asset.open', { asset: assetId })} />
      <Item icon={MousePointerClick} title={t.prefabs.selectInstances} onClick={() => dispatch('asset.select_instances', { asset: assetId })} />
      <Item icon={Replace} title={t.prefabs.replaceWith} onClick={() => useSceneUi.setState({ replaceFrom: assetId })} />
    </>
  );
}
