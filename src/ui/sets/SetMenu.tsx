import { Menu } from '@base-ui/react/menu';
import { ChevronRight, Globe, Layers, Map as MapIcon, Sparkles, Upload } from 'lucide-react';
import { selectActiveDoc, useApp } from '../../app/store';
import { useSetLibrary } from '../../bridge/sets';
import { particleKinds } from '../../core/sets/types';
import { setLibrary } from '../../core/sets/library';
import { documentName, useT } from '../../i18n';
import { dispatch } from '../actions';
import { ActionItem, MenuPopup, MenuSeparator, Submenu } from '../menu';

/** The "Set" menu of the menu bar: new sets and maps, inserting and editing sets, GeoJSON, particles, the browser. */
export function SetMenu() {
  const t = useT();
  return (
    <Menu.Root>
      <Menu.Trigger className="h-7 rounded-md px-2.5 text-[calc(13px*var(--font-scale))] text-dim outline-none hover:bg-raised hover:text-text focus-visible:bg-raised focus-visible:text-text data-[popup-open]:bg-raised data-[popup-open]:text-text">
        {t.sets.menu}
      </Menu.Trigger>
      <MenuPopup>
        <ActionItem id="set.new" icon={Layers} />
        <ActionItem id="set.new_map" icon={MapIcon} />
        <ActionItem id="set.new_earth" icon={Globe} />
        <MenuSeparator />
        <ActionItem id="set.insert_file" icon={Upload} />
        <ActionItem id="set.open_active" />
        <ActionItem id="set.reload_all" />
        <MenuSeparator />
        <ActionItem id="map.import_file" />
        <MenuSeparator />
        <Submenu title={t.sets.particles} icon={Sparkles}>
          <SetAddItems particlesOnly />
        </Submenu>
        <MenuSeparator />
        <ActionItem id="set.browser" />
      </MenuPopup>
    </Menu.Root>
  );
}

/** Entries of the Add menu: insert a set, add particles. */
export function SetAddItems({ particlesOnly = false }: { particlesOnly?: boolean }) {
  return (
    <>
      {!particlesOnly && <ActionItem id="set.insert_file" icon={Layers} />}
      {particleKinds.map((kind) => (
        <ActionItem key={kind} id={`particles.add_${kind}`} icon={particlesOnly ? undefined : Sparkles} />
      ))}
    </>
  );
}

/** "Folge 1 › Karte NRW" over the viewport when a set was opened from another document; the first part goes back. */
export function SetBreadcrumb() {
  const t = useT();
  useSetLibrary();
  const doc = useApp(selectActiveDoc);
  const parentId = setLibrary.openedFrom.get(doc.id);
  const parent = useApp((s) => (parentId ? s.docs[parentId] : undefined));
  if (!parent) return null;
  return (
    <nav aria-label={t.sets.breadcrumb} className="pointer-events-auto absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-line bg-panel/90 px-2.5 py-1 text-[calc(12.5px*var(--font-scale))] backdrop-blur-sm">
      <button className="text-dim hover:text-text" title={t.sets.breadcrumb} onClick={() => void dispatch('document.switch', { id: parent.id })}>
        {documentName(parent, t)}
      </button>
      <ChevronRight size={13} className="text-faint" />
      <span className="text-text">{documentName(doc, t)}</span>
    </nav>
  );
}
