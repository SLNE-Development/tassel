import { Aperture } from 'lucide-react';
import { selectActiveDoc, useApp } from '../../app/store';
import { renderSettingsOf } from '../../core/render';
import { useT } from '../../i18n';
import { Tip } from '../Tip';
import { RenderSettingsForm } from './RenderSettings';
import { openRenderDialog } from './renderStore';

/**
 * The render settings of the document as a dockable panel (the same form as in the render dialog), with a
 * button that opens the dialog and renders the picture.
 */
export function RenderPanel() {
  const t = useT();
  const doc = useApp(selectActiveDoc);
  return (
    <section aria-label={t.workbench.panels.render} className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel [&>div>section:first-child]:pt-0">
      <RenderSettingsForm settings={renderSettingsOf(doc.state)} />
      <div className="flex shrink-0 border-t border-line p-3">
        <Tip label={t.workbench.renderPanel.renderImageTip}>
          <button
            className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md bg-accent px-3.5 text-[calc(13px*var(--font-scale))] font-medium text-accent-ink hover:brightness-110"
            onClick={() => openRenderDialog({ start: true })}
          >
            <Aperture size={14} strokeWidth={1.75} />
            {t.workbench.renderPanel.renderImage}
          </button>
        </Tip>
      </div>
    </section>
  );
}
