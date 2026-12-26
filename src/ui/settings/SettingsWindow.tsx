import { Dialog } from '@base-ui/react/dialog';
import {
  Bot,
  Box,
  Brush,
  Folder,
  Image as ImageIcon,
  Keyboard,
  Blocks,
  Move3d,
  Palette,
  PanelsTopLeft,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { McpSection } from '../agentTools/McpSection';
import { useKeymap } from '../keymap';
import { LayoutsDialogBody } from '../layout/LayoutMenu';
import { resetAllLayouts } from '../layout/layoutStore';
import { MinecraftAssetsSection } from '../preview/MinecraftAssetsSection';
import { notifyError, notifySuccess } from '../toast';
import { useUi } from '../uiStore';
import { useUpdater } from '../../app/updater';
import { Confirm, smallButton } from './Confirm';
import { fileNameOf, pickTextFile, saveTextFile } from './files';
import { ImportPreview } from './ImportPreview';
import { isShown, search, settingsOf, visibleCategories, type CategoryId, type PageId, type SettingDef } from './registry';
import { changedIn, changedSetting, resetEverything, resetSettings } from './reset';
import { ResetButton, SettingRow, useValues } from './SettingRow';
import { ShortcutsPage } from './ShortcutsPage';
import { ThemesPage } from './ThemesPage';
import { applyImport, exportSettings, planImport, type ImportPlan } from './transfer';
import { UpdatesPage } from './UpdatesPage';

const icons: Record<CategoryId, LucideIcon> = {
  appearance: Palette,
  layout: PanelsTopLeft,
  viewport: Box,
  navigation: Move3d,
  editing: Pencil,
  files: Folder,
  textures: Brush,
  rendering: ImageIcon,
  minecraft: Blocks,
  ai: Bot,
  shortcuts: Keyboard,
  updates: RefreshCw,
};

function LayoutsPage() {
  const t = useT().settings;
  return (
    <div className="flex flex-col gap-3">
      <LayoutsDialogBody onClose={() => {}} focus={false} />
      <div>
        <button type="button" className={smallButton} onClick={resetAllLayouts}>
          <RotateCcw size={13} />
          {t.resetArrangement}
        </button>
      </div>
    </div>
  );
}

function Page({ page }: { page: PageId }) {
  switch (page) {
    case 'themes':
      return <ThemesPage />;
    case 'layouts':
      return <LayoutsPage />;
    case 'minecraftAssets':
      return <MinecraftAssetsSection bare />;
    case 'mcp':
      return <McpSection bare />;
    case 'shortcuts':
      return <ShortcutsPage />;
    case 'updates':
      return <UpdatesPage />;
  }
}

/** A page entry: a block with a heading (and a reset button while it differs from the default). */
function Block({ def, titled, changed, onReset }: { def: SettingDef; titled: boolean; changed: boolean; onReset(): void }) {
  const t = useT();
  const label = def.label(t);
  if (def.control.type !== 'page') return null;
  return (
    <section aria-label={label} data-setting={def.id} className="flex flex-col gap-3 py-3">
      {titled && (
        <div className="flex items-center gap-2">
          <h3 className="font-display text-[calc(13px*var(--font-scale))] font-semibold text-text">{label}</h3>
          {changed && !def.noReset && <ResetButton label={t.settings.resetOne(label)} onClick={onReset} />}
        </div>
      )}
      <Page page={def.control.page} />
    </section>
  );
}

function Results({ query, onOpen }: { query: string; onOpen(category: CategoryId): void }) {
  const t = useT();
  const values = useValues();
  const found = search(query, values);
  if (found.length === 0) return <p className="py-6 text-[calc(13px*var(--font-scale))] text-faint">{t.settings.nothingFound(query)}</p>;
  const byCategory = visibleCategories.map((category) => ({ category, entries: found.filter((def) => def.category === category) })).filter((group) => group.entries.length > 0);
  return (
    <div className="flex flex-col gap-4">
      {byCategory.map(({ category, entries }) => (
        <section key={category} aria-label={t.settings.categories[category]}>
          <h3 className="flex items-center gap-1.5 text-[calc(11px*var(--font-scale))] font-semibold tracking-wide text-faint uppercase">{t.settings.categories[category]}</h3>
          <div className="divide-y divide-line">
            {entries.map((def) =>
              def.control.type === 'page' ? (
                <div key={def.id} className="flex items-center gap-3 py-2">
                  <span className="min-w-0 flex-1 text-[calc(13px*var(--font-scale))] text-text">{def.label(t)}</span>
                  <button type="button" className={smallButton} onClick={() => onOpen(category)}>
                    {t.settings.open}
                  </button>
                </div>
              ) : (
                <SettingRow key={def.id} def={def} values={values} />
              ),
            )}
          </div>
        </section>
      ))}
    </div>
  );
}

function CategoryPage({ category }: { category: CategoryId }) {
  const values = useValues();
  const entries = settingsOf(category).filter((def) => isShown(def, values));
  const onlyPage = entries.length === 1 && entries[0].control.type === 'page';
  // Rows in a run share one list with dividers; blocks stand between them.
  const runs: (SettingDef | SettingDef[])[] = [];
  for (const def of entries) {
    const last = runs[runs.length - 1];
    if (def.control.type === 'page') runs.push(def);
    else if (Array.isArray(last)) last.push(def);
    else runs.push([def]);
  }
  return (
    <div className="flex flex-col divide-y divide-line">
      {runs.map((run, i) =>
        Array.isArray(run) ? (
          <div key={i} className="divide-y divide-line/60">
            {run.map((def) => (
              <SettingRow key={def.id} def={def} values={values} />
            ))}
          </div>
        ) : (
          <Block key={run.id} def={run} titled={!onlyPage} changed={changedSetting(run, values)} onReset={() => void resetSettings([run])} />
        ),
      )}
    </div>
  );
}

type Question = null | 'all' | 'category' | { plan: ImportPlan };

/** Everything inside the window's frame (exported for the test). */
export function SettingsBody() {
  const t = useT();
  const s = t.settings;
  const category = useUi((state) => state.settingsCategory) as CategoryId;
  const values = useValues();
  // The reset state of the pages with a store of their own.
  useKeymap((state) => state.overrides);
  useKeymap((state) => state.preset);
  useUpdater((state) => state.settings);
  const [query, setQuery] = useState('');
  const [question, setQuestion] = useState<Question>(null);
  const main = useRef<HTMLDivElement>(null);
  const searching = query.trim() !== '';
  const current = visibleCategories.includes(category) ? category : visibleCategories[0];
  const changed = changedIn(current, values);
  const select = (next: CategoryId) => {
    setQuery('');
    useUi.setState({ settingsCategory: next });
  };
  useEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [current, searching]);
  const fullBleed = !searching && current === 'shortcuts';

  const doExport = async () => {
    try {
      if (await saveTextFile(fileNameOf('lowpo-settings', 'settings'), exportSettings())) notifySuccess(s.exported);
    } catch (error) {
      notifyError(error);
    }
  };
  const doImport = async () => {
    try {
      const text = await pickTextFile();
      if (text !== null) setQuestion({ plan: planImport(text) });
    } catch (error) {
      notifyError(s.importFailed(error instanceof Error ? error.message : String(error)));
    }
  };
  const finishImport = ({ done, failed }: ReturnType<typeof applyImport>) => {
    if (done.length > 0) notifySuccess(s.imported(done.length));
    if (failed.length > 0) notifyError(s.applyFailed(failed.map((f) => `${s.parts[f.id]} (${f.message})`).join(', ')));
  };
  const plan = typeof question === 'object' && question !== null ? question.plan : null;

  return (
    <>
      <nav aria-label={s.categoriesLabel} className="flex w-[calc(200px*var(--font-scale))] shrink-0 flex-col gap-2 border-r border-line bg-panel p-3">
        <label className="relative block">
          <span className="sr-only">{s.search}</span>
          <Search size={14} aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input
            type="search"
            value={query}
            placeholder={s.search}
            aria-label={s.search}
            autoComplete="off"
            spellCheck={false}
            className="h-8 w-full min-w-0 rounded-md bg-ink pr-2 pl-8 text-[calc(13px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset placeholder:text-faint focus:ring-accent [&::-webkit-search-cancel-button]:hidden"
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
              }
            }}
          />
        </label>
        <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
          {visibleCategories.map((id) => {
            const Icon = icons[id];
            const active = !searching && id === current;
            return (
              <li key={id}>
                <button
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-8 w-full items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-[calc(13px*var(--font-scale))] ${
                    active ? 'bg-selection font-semibold text-selection-ink' : 'text-dim hover:bg-raised hover:text-text'
                  }`}
                  onClick={() => select(id)}
                >
                  <Icon size={15} strokeWidth={1.75} className="shrink-0" />
                  <span className="min-w-0 leading-tight wrap-anywhere">{s.categories[id]}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-line py-2 pr-2.5 pl-5">
          <h2 className="font-display text-[calc(17px*var(--font-scale))] font-semibold text-text">{searching ? s.results : s.categories[current]}</h2>
          {!searching && (
            <button type="button" disabled={changed.length === 0} className={`${smallButton} ml-2`} onClick={() => setQuestion('category')}>
              <RotateCcw size={12} />
              {s.resetCategory}
            </button>
          )}
          <Dialog.Close aria-label={t.common.close} className="ml-auto flex size-8 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text">
            <X size={16} strokeWidth={1.75} />
          </Dialog.Close>
        </header>

        <div ref={main} className={fullBleed ? 'flex min-h-0 flex-1 flex-col' : 'min-h-0 flex-1 overflow-y-auto px-5 py-2'}>
          {searching ? <Results query={query} onOpen={select} /> : fullBleed ? <ShortcutsPage /> : <CategoryPage category={current} />}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-5 py-2.5">
          <span className="min-w-0 flex-1 text-[calc(12.5px*var(--font-scale))] text-faint">{s.appliesAtOnce}</span>
          <button type="button" className={smallButton} onClick={() => void doImport()}>
            {s.import}
          </button>
          <button type="button" className={smallButton} onClick={() => void doExport()}>
            {s.export}
          </button>
          <button type="button" className={smallButton} onClick={() => setQuestion('all')}>
            {s.resetAll}
          </button>
        </footer>
      </div>

      <Confirm open={question === 'all'} title={s.resetAllTitle} confirmLabel={s.resetAllConfirm} onClose={() => setQuestion(null)} onConfirm={() => void resetEverything()}>
        <p>{s.resetAllText}</p>
        <p className="mt-2 font-medium text-text">{s.keptTitle}</p>
        <ul className="mt-0.5 list-disc pl-5">
          {s.kept.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </Confirm>
      <Confirm open={question === 'category'} title={s.resetCategoryTitle(s.categories[current])} confirmLabel={s.resetCategory} onClose={() => setQuestion(null)} onConfirm={() => void resetSettings(changed)}>
        <ul className="list-disc pl-5">
          {changed.map((def) => (
            <li key={def.id}>{def.label(t)}</li>
          ))}
        </ul>
      </Confirm>
      <Confirm open={plan !== null} title={s.importTitle} confirmLabel={s.importConfirm} confirmDisabled={!plan?.parts.some((part) => part.status === 'valid')} onClose={() => setQuestion(null)} onConfirm={() => plan && finishImport(applyImport(plan))}>
        {plan && <ImportPreview plan={plan} />}
      </Confirm>
    </>
  );
}

/** The settings window: categories and search on the left, the page on the right. Every change applies at once. */
export function SettingsWindow() {
  const open = useUi((state) => state.preferencesOpen);
  const title = useT().preferences.title;
  return (
    <Dialog.Root open={open} onOpenChange={(preferencesOpen) => useUi.setState({ preferencesOpen })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Popup aria-label={title} className="anim-pop fixed inset-0 z-50 m-auto flex h-[min(46rem,calc(100%-2rem))] w-[min(72rem,calc(100%-2rem))] overflow-hidden rounded-xl border border-line-strong bg-overlay shadow-pop outline-none">
          {open && <SettingsBody />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
