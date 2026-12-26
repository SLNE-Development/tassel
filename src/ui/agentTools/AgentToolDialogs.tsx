import { invoke, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { Download, FolderOpen, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { savePath } from '../../bridge/dialogPaths';
import { suggestedFileName } from '../../bridge/fileNames';
import { execute } from '../../app/store';
import { getT, useT } from '../../i18n';
import { Switch } from '../controls';
import { inputClass, labelClass, outlineButton, primaryButton, ProjectDialog, quietButton } from '../projects/dialogParts';
import { notifyError, notifySuccess } from '../toast';
import { useAgentToolsUi, validZoom, type GalleryImage } from './agentToolsStore';

/** A number field that may be left empty ("auto"). */
function OptionalNumber({ label, value, placeholder, onChange }: { label: string; value: string; placeholder: string; onChange(value: string): void }) {
  return (
    <label className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-3">
      <span className={labelClass}>{label}</span>
      <input className={inputClass} inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={labelClass}>{label}</span>
      <Switch checked={checked} label={label} onChange={onChange} />
    </div>
  );
}

const parsed = (text: string): number | undefined => {
  const value = Number(text.replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : undefined;
};

/** The survey dialog: the same settings as view.survey; the sheets open in the gallery. */
function SurveyDialog() {
  const t = useT().agentTools.survey;
  const openState = useAgentToolsUi((s) => s.surveyOpen);
  const [aerial, setAerial] = useState(true);
  const [perGroup, setPerGroup] = useState(true);
  const [annotate, setAnnotate] = useState(true);
  const [cell, setCell] = useState('');
  const [height, setHeight] = useState('');
  const [angle, setAngle] = useState('60');
  const [folder, setFolder] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const close = () => useAgentToolsUi.setState({ surveyOpen: false });

  const chooseFolder = async () => {
    const chosen = await open({ directory: true, multiple: false });
    if (typeof chosen === 'string') setFolder(chosen);
  };

  const start = async () => {
    setRunning(true);
    try {
      await execute('view.survey', {
        aerial,
        perGroup,
        annotate,
        ...(parsed(cell) !== undefined ? { cell: parsed(cell) } : {}),
        ...(parsed(height) !== undefined ? { height: parsed(height) } : {}),
        angle: Math.min(90, Math.max(5, parsed(angle) ?? 60)),
        ...(folder ? { saveTo: folder } : {}),
      });
      close();
    } catch (error) {
      notifyError(error);
    } finally {
      setRunning(false);
    }
  };

  return (
    <ProjectDialog
      open={openState}
      onClose={close}
      title={t.title}
      footer={
        <>
          <button className={quietButton} onClick={close}>
            {t.cancel}
          </button>
          <button className={`${primaryButton} flex items-center gap-1.5`} disabled={running || (!aerial && !perGroup)} onClick={() => void start()}>
            {running && <LoaderCircle size={14} className="animate-spin" />}
            {running ? t.running : t.start}
          </button>
        </>
      }
    >
      <SwitchRow label={t.aerial} checked={aerial} onChange={setAerial} />
      <OptionalNumber label={t.cell} value={cell} placeholder={t.auto} onChange={setCell} />
      <OptionalNumber label={t.height} value={height} placeholder={t.auto} onChange={setHeight} />
      <OptionalNumber label={t.angle} value={angle} placeholder="60" onChange={setAngle} />
      <SwitchRow label={t.perGroup} checked={perGroup} onChange={setPerGroup} />
      <SwitchRow label={t.annotate} checked={annotate} onChange={setAnnotate} />
      {isTauri() && (
        <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-3">
          <span className={labelClass}>{t.saveTo}</span>
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[calc(12px*var(--font-scale))] text-dim" title={folder ?? ''}>
              {folder ?? t.noFolder}
            </span>
            <button className={`${outlineButton} flex shrink-0 items-center gap-1.5 px-2.5`} onClick={() => void chooseFolder()}>
              <FolderOpen size={14} strokeWidth={1.75} />
              {t.chooseFolder}
            </button>
          </div>
        </div>
      )}
    </ProjectDialog>
  );
}

async function saveImage(image: GalleryImage) {
  if (!image.base64) return;
  const path = await save({ defaultPath: savePath('imageFolder', suggestedFileName(image.label.replace(/\.png$/i, ''), 'png')), filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (!path) return;
  await invoke('write_binary_file', { path, base64: image.base64 });
  notifySuccess(getT().agentTools.gallery.saved, path);
}

/** The gallery: contact sheets of a survey (from the dialog or an agent), largest first. */
function GalleryDialog() {
  const t = useT().agentTools.gallery;
  const { galleryOpen, galleryTitle, images } = useAgentToolsUi();
  const [zoomState, setZoomed] = useState<number | null>(null);
  const zoomed = validZoom(zoomState, images.length);
  // A new gallery, or closing this one, starts unzoomed (otherwise only one image of the new set shows).
  useEffect(() => setZoomed(null), [images, galleryOpen]);
  return (
    <ProjectDialog open={galleryOpen} onClose={() => (setZoomed(null), useAgentToolsUi.setState({ galleryOpen: false }))} title={galleryTitle || t.title} width="72rem">
      {images.length === 0 ? (
        <p className="text-[calc(13px*var(--font-scale))] text-faint">{t.empty}</p>
      ) : (
        <div className={zoomed === null ? 'grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3' : 'flex flex-col gap-3'}>
          {images.map((image, i) =>
            zoomed !== null && zoomed !== i ? null : (
              <figure key={i} className="flex min-w-0 flex-col gap-1.5 rounded-lg bg-ink p-2 ring-1 ring-line ring-inset">
                {image.base64 && (
                  <img
                    alt={image.label}
                    src={`data:image/png;base64,${image.base64}`}
                    className="w-full cursor-zoom-in rounded-md object-contain"
                    onClick={() => setZoomed(zoomed === i ? null : i)}
                  />
                )}
                <figcaption className="flex min-w-0 items-center gap-2 text-[calc(12px*var(--font-scale))] text-dim">
                  <span className="min-w-0 flex-1 truncate" title={image.path ?? image.label}>
                    {image.path ?? image.label}
                  </span>
                  {isTauri() && image.base64 && (
                    <button className={`${quietButton} flex h-7 items-center gap-1.5 px-2`} onClick={() => void saveImage(image).catch(notifyError)}>
                      <Download size={13} strokeWidth={1.75} />
                      {t.save}
                    </button>
                  )}
                </figcaption>
              </figure>
            ),
          )}
        </div>
      )}
    </ProjectDialog>
  );
}

/** The dialogs of the agent tools, mounted once in the app shell. */
export function AgentToolDialogs() {
  return (
    <>
      <SurveyDialog />
      <GalleryDialog />
    </>
  );
}
