import { useT } from '../i18n';
import { useUi } from './uiStore';
import { useShortcutLabel } from './useShortcutLabel';

/** The line over the viewport that says what the running knife or slide wants from the mouse and the keys. */
export function EditToolHint() {
  const t = useT();
  const knife = useUi((s) => s.knife !== null);
  const slide = useUi((s) => s.slide);
  // The keys the user has now (they can be changed in the settings).
  const keys = { confirm: useShortcutLabel('mesh.tool_confirm'), back: useShortcutLabel('mesh.tool_back'), cancel: useShortcutLabel('mesh.tool_cancel') };
  const text = slide ? t.slide.hint(Math.round(slide.factor * 100), keys) : knife ? t.knife.hint(keys) : null;
  if (!text) return null;
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-3 left-1/2 z-10 max-w-[calc(100%-1.5rem)] -translate-x-1/2 rounded-lg border border-line-strong bg-overlay/95 px-3 py-1.5 text-center text-[calc(12.5px*var(--font-scale))] text-dim shadow-pop"
    >
      {text}
    </div>
  );
}
