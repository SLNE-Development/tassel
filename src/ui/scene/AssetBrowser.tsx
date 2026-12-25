// The asset browser: the document's assets (prefabs) with thumbnails, search and tags. Drag an asset into the
// viewport to place it; the context menu opens it, selects or replaces its instances.
import { ContextMenu } from '@base-ui/react/context-menu';
import { Boxes, FilePlus2, FolderOpen, MousePointerClick, Package, RefreshCw, Replace, Shapes, Sprout, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { execute, selectDocState, services, useApp } from '../../app/store';
import { assetUsers } from '../../core/assets/model';
import type { AssetDef } from '../../core/types';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { openAsset } from '../loadDocument';
import { itemClass, MenuSeparator, popupClass } from '../menu';
import { notifyError } from '../toast';
import { ASSET_DRAG_TYPE, defineAssetFromFile, defineAssetFromSelection, openScatter, useSceneUi } from './sceneUi';

const iconButton = 'flex size-6 items-center justify-center rounded text-faint hover:bg-raised hover:text-text disabled:opacity-40';

/** Thumbnails are made once per asset revision and session, in the background. */
const requested = new Set<string>();

function useThumbnails(assets: readonly AssetDef[]): void {
  useEffect(() => {
    if (!services.viewport) return;
    for (const asset of assets) {
      const key = `${asset.id}@${asset.revision}`;
      if (asset.thumbnail || requested.has(key)) continue;
      requested.add(key);
      // Quietly: a missing thumbnail only shows the placeholder.
      execute('asset.make_thumbnail', { asset: asset.id }).catch(() => undefined);
    }
  }, [assets]);
}

function MenuItem({ icon: Icon, title, disabled, onClick }: { icon: LucideIcon; title: string; disabled?: boolean; onClick(): unknown }) {
  return (
    <ContextMenu.Item className={itemClass} disabled={disabled} onClick={() => Promise.resolve(onClick()).catch(notifyError)}>
      <span className="flex w-4 shrink-0 justify-center">
        <Icon size={15} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 truncate">{title}</span>
    </ContextMenu.Item>
  );
}

function AssetCard({ asset, count, picked }: { asset: AssetDef; count: number; picked: boolean }) {
  const t = useT();
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger
        className={`flex cursor-grab flex-col gap-1 rounded-md p-1.5 text-left ring-1 ring-inset ${picked ? 'bg-accent/10 ring-accent' : 'ring-line hover:bg-raised hover:ring-line-strong'}`}
        draggable
        title={t.prefabs.dragHint}
        onDragStart={(e) => {
          e.dataTransfer.setData(ASSET_DRAG_TYPE, asset.id);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={() => useSceneUi.setState({ browserAsset: asset.id })}
        onDoubleClick={() => void dispatch('asset.place', { asset: asset.id })}
      >
        <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded bg-ink">
          {asset.thumbnail ? <img alt="" src={`data:image/png;base64,${asset.thumbnail}`} className="h-full w-full object-contain" draggable={false} /> : <Package size={28} strokeWidth={1.25} className="text-faint" />}
        </div>
        <span className="truncate text-[calc(12px*var(--font-scale))] text-text">{asset.name}</span>
        <span className="tnum truncate text-[calc(11px*var(--font-scale))] text-faint">{t.prefabs.instances(count)}</span>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50 outline-none">
          <ContextMenu.Popup className={popupClass}>
            <MenuItem icon={Shapes} title={t.prefabs.place} onClick={() => dispatch('asset.place', { asset: asset.id })} />
            <MenuItem icon={FolderOpen} title={t.prefabs.open} onClick={() => openAsset(asset.id)} />
            <MenuItem icon={MousePointerClick} title={t.prefabs.selectInstances} disabled={count === 0} onClick={() => dispatch('asset.select_instances', { asset: asset.id })} />
            <MenuItem icon={Replace} title={t.prefabs.replaceWith} disabled={count === 0} onClick={() => useSceneUi.setState({ replaceFrom: asset.id })} />
            <MenuItem icon={RefreshCw} title={t.prefabs.reload} disabled={!asset.path} onClick={() => dispatch('asset.reload', { asset: asset.id })} />
            <MenuSeparator />
            <MenuItem icon={Trash2} title={t.prefabs.delete} onClick={() => dispatch('asset.delete', { asset: asset.id, deleteInstances: true })} />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** Details of the picked asset: path, parts, tags. */
function AssetDetails({ asset }: { asset: AssetDef }) {
  const t = useT();
  const [tags, setTags] = useState(asset.tags.join(', '));
  useEffect(() => setTags(asset.tags.join(', ')), [asset.tags]);
  const commitTags = () => {
    const next = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
    if (next.join(',') !== asset.tags.join(',')) void dispatch('asset.set_tags', { asset: asset.id, tags: next });
  };
  return (
    <div className="flex flex-col gap-1.5 border-t border-line px-3 py-2.5 text-[calc(12px*var(--font-scale))]">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium text-text">{asset.name}</span>
        <span className="shrink-0 text-faint">{t.prefabs.parts(asset.parts.length)}</span>
      </div>
      <span className="truncate text-faint" title={asset.path ?? undefined}>
        {asset.path ?? t.prefabs.embedded}
      </span>
      <input
        aria-label={t.prefabs.tags}
        placeholder={t.prefabs.tagsPlaceholder}
        className="h-7 w-full min-w-0 rounded-md bg-ink px-2 text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent"
        value={tags}
        onChange={(e) => setTags(e.currentTarget.value)}
        onBlur={commitTags}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </div>
  );
}

export function AssetBrowser() {
  const t = useT();
  const assets = useApp(useShallow((s) => Object.values(selectDocState(s).assets ?? {})));
  const counts = useApp(
    useShallow((s) => {
      const state = selectDocState(s);
      return Object.values(state.assets ?? {}).map((a) => assetUsers(state, a.id).reduce((n, id) => n + (state.objects[id].instances?.items.length ?? 1), 0));
    }),
  );
  const picked = useSceneUi((s) => s.browserAsset);
  const [query, setQuery] = useState('');
  useThumbnails(assets);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets
      .map((asset, i) => ({ asset, count: counts[i] ?? 0 }))
      .filter(({ asset }) => !q || asset.name.toLowerCase().includes(q) || asset.tags.some((tag) => tag.toLowerCase().includes(q)))
      .sort((a, b) => a.asset.name.localeCompare(b.asset.name));
  }, [assets, counts, query]);
  const current = assets.find((a) => a.id === picked);

  return (
    <section aria-label={t.prefabs.browser} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-8 shrink-0 items-center gap-1 pr-2 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-[calc(12px*var(--font-scale))] font-semibold text-dim">{t.prefabs.browser}</h2>
        <button aria-label={t.prefabs.defineFromFile} title={t.prefabs.defineFromFile} className={iconButton} onClick={() => defineAssetFromFile().catch(notifyError)}>
          <FilePlus2 size={14} />
        </button>
        <button aria-label={t.prefabs.defineFromSelection} title={t.prefabs.defineFromSelection} className={iconButton} onClick={() => void defineAssetFromSelection()}>
          <Boxes size={14} />
        </button>
        <button aria-label={t.prefabs.scatter} title={t.prefabs.scatter} className={iconButton} onClick={openScatter}>
          <Sprout size={14} />
        </button>
      </header>
      <div className="px-2 pb-2">
        <input
          type="search"
          aria-label={t.prefabs.search}
          placeholder={t.prefabs.search}
          className="h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {assets.length === 0 ? (
          <p className="px-1 text-[calc(12.5px*var(--font-scale))] leading-relaxed text-faint">{t.prefabs.empty}</p>
        ) : shown.length === 0 ? (
          <p className="px-1 text-[calc(12.5px*var(--font-scale))] text-faint">{t.prefabs.noMatch}</p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(84px,1fr))] gap-1.5">
            {shown.map(({ asset, count }) => (
              <AssetCard key={asset.id} asset={asset} count={count} picked={asset.id === picked} />
            ))}
          </div>
        )}
      </div>
      {current && <AssetDetails asset={current} />}
    </section>
  );
}
