import { Camera, FolderOpen, Layers, MapPin, Mountain, PanelLeftClose, Plus, RefreshCw, SquareDashedMousePointer, Trash2, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { selectActiveDoc, selectDocState, useApp } from '../../app/store';
import { frameOf } from '../../app/playback';
import { useSetLibrary } from '../../bridge/sets';
import { docFormat } from '../../core/formats';
import { environmentPresets, renderSettingsOf } from '../../core/render';
import { setKey, setLibrary } from '../../core/sets/library';
import { markerKinds, regionCentroid } from '../../core/map/build';
import { mapStyles, setParamTypes, setRuleActions, type SetParamType, type SetRuleAction } from '../../core/sets/types';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { Switch } from '../controls';
import { notifyError, notifyInfo, notifySuccess } from '../toast';
import { buttonClass, hintClass, iconButtonClass, Labeled, NumberField, PanelHeader, Section, Select, TextField } from './fields';
import { importGeoJsonFile, insertSetFromFile, reloadSets, setBrowserOpen } from './setUi';
import { Tip } from '../Tip';

const rowClass = 'flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[calc(12.5px*var(--font-scale))] text-dim hover:bg-raised hover:text-text';

/** The sets the user can pick from: loaded files, saved set documents and the built-in ones. */
export function useKnownSets(): { path: string; name: string }[] {
  const version = useSetLibrary();
  const docs = useApp((s) => s.docs);
  return useMemo(() => {
    const out = new Map<string, { path: string; name: string }>();
    for (const set of setLibrary.list()) out.set(setKey(set.path), { path: set.path, name: set.name });
    for (const doc of Object.values(docs)) if (doc.filePath && docFormat(doc.state) === 'set') out.set(setKey(doc.filePath), { path: doc.filePath, name: doc.name });
    for (const name of setLibrary.builtinNames()) out.set(`builtin:${name}`, { path: `builtin:${name}`, name: name.charAt(0).toUpperCase() + name.slice(1) });
    return [...out.values()];
  }, [docs, version]);
}

// ------------------------------------------------------------------------------------------- set browser

/** The set browser: known sets to insert or open, and the active document's inclusions and set shots. */
export function SetBrowserPanel() {
  const t = useT();
  const sets = useKnownSets();
  const state = useApp(selectDocState);
  const format = docFormat(state);
  const scene = format === 'free' || format === 'set';
  const inclusions = state.order.map((id) => state.objects[id]).filter((o) => o?.setRef);
  const [shot, setShot] = useState({ from: 0, to: 59, path: '' });
  return (
    <aside aria-label={t.sets.browser} className="flex min-h-0 min-w-0 flex-col border-r border-line bg-panel">
      <PanelHeader title={t.sets.browser}>
        <Tip label={t.sets.reload}>
          <button aria-label={t.sets.reload} className={iconButtonClass} onClick={() => void reloadSets()}>
            <RefreshCw size={14} strokeWidth={1.75} />
          </button>
        </Tip>
        <Tip label={t.common.close}>
          <button aria-label={t.common.close} className={iconButtonClass} onClick={() => setBrowserOpen(false)}>
            <PanelLeftClose size={14} strokeWidth={1.75} />
          </button>
        </Tip>
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section
          title={t.sets.loaded}
          actions={
            <button className={buttonClass} disabled={!scene} onClick={() => void insertSetFromFile()}>
              <Upload size={13} /> {t.sets.insert}
            </button>
          }
        >
          {sets.length === 0 && <p className={hintClass}>{t.sets.none}</p>}
          {sets.map((set) => {
            const error = setLibrary.failure(set.path);
            return (
              <div key={set.path} className={rowClass} title={error ? `${t.sets.loadError}: ${error}` : set.path}>
                <Layers size={14} strokeWidth={1.75} className={`shrink-0 ${error ? 'text-danger' : 'text-faint'}`} />
                <span className="min-w-0 flex-1 truncate">{set.name}</span>
                <button className={`${buttonClass} h-6 px-2`} disabled={!scene} onClick={() => void dispatch('set.insert', { path: set.path })}>
                  {t.sets.insertHere}
                </button>
                <Tip label={t.sets.open}>
                  <button aria-label={t.sets.open} className={iconButtonClass} onClick={() => void dispatch('set.open', { path: set.path })}>
                    <FolderOpen size={14} strokeWidth={1.75} />
                  </button>
                </Tip>
              </div>
            );
          })}
        </Section>
        <Section title={t.sets.inclusions}>
          {inclusions.length === 0 && <p className={hintClass}>{t.sets.noInclusions}</p>}
          {inclusions.map((obj) => (
            <div key={obj!.id} className={`${rowClass} cursor-pointer`} onClick={() => void dispatch('scene.select', { ids: [obj!.id] })} onDoubleClick={() => void dispatch('set.open', { id: obj!.id })} title={obj!.setRef!.path}>
              <Layers size={14} strokeWidth={1.75} className="shrink-0 text-accent" />
              <span className="min-w-0 flex-1 truncate">{obj!.name}</span>
            </div>
          ))}
        </Section>
        {scene && (
          <Section title={t.sets.shots}>
            {(state.setShots ?? []).length === 0 && <p className={hintClass}>{t.sets.noShots}</p>}
            {(state.setShots ?? []).map((s) => (
              <div key={s.id} className={rowClass}>
                <span className="tnum shrink-0 text-faint">
                  {s.from}–{s.to}
                </span>
                <span className="min-w-0 flex-1 truncate" title={s.path}>
                  {sets.find((k) => setKey(k.path) === setKey(s.path))?.name ?? s.path}
                </span>
                <Tip label={t.sets.remove(`${s.from}–${s.to}`)}>
                  <button aria-label={t.sets.remove(`${s.from}–${s.to}`)} className={iconButtonClass} onClick={() => void dispatch('set.shot_remove', { id: s.id })}>
                    <Trash2 size={13} strokeWidth={1.75} />
                  </button>
                </Tip>
              </div>
            ))}
            <div className="grid grid-cols-[1fr_1fr] gap-1.5">
              <Labeled label={t.sets.from}>
                <NumberField label={t.sets.from} value={shot.from} min={0} onCommit={(from) => setShot((v) => ({ ...v, from }))} />
              </Labeled>
              <Labeled label={t.sets.to}>
                <NumberField label={t.sets.to} value={shot.to} min={0} onCommit={(to) => setShot((v) => ({ ...v, to }))} />
              </Labeled>
            </div>
            <Select label={t.sets.pickSet} value={shot.path} options={sets.map((s) => ({ value: s.path, title: s.name }))} onChange={(path) => setShot((v) => ({ ...v, path }))} />
            <button className={buttonClass} disabled={!shot.path || shot.to < shot.from} onClick={() => void dispatch('set.shot_add', shot)}>
              <Plus size={13} /> {t.sets.addShot}
            </button>
          </Section>
        )}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------------------------------ set settings

/** Settings of the active set document: unit, sky and light, parameters, outputs and rules. */
export function SetSettingsPanel() {
  const t = useT();
  const doc = useApp(selectActiveDoc);
  const state = doc.state;
  const set = state.set;
  const render = renderSettingsOf(state);
  const [param, setParam] = useState<{ name: string; type: SetParamType }>({ name: '', type: 'string' });
  const [output, setOutput] = useState('');
  const [rule, setRule] = useState<{ when: string; ids: string; action: SetRuleAction; value: string }>({ when: '', ids: '', action: 'hide', value: '' });
  if (!set) return null;
  const outputName = (fallback: string) => output.trim() || fallback;
  return (
    <section aria-label={t.sets.settings} className="flex min-h-0 min-w-0 flex-col border-t border-line">
      <PanelHeader title={`${t.sets.settings}: ${doc.name}`} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section title={t.sets.sky}>
          <Labeled label={t.sets.unitMeters}>
            <NumberField label={t.sets.unitMeters} value={set.unitMeters} min={0.000001} onCommit={(unitMeters) => void dispatch('set.set_settings', { unitMeters })} />
          </Labeled>
          <Labeled label={t.sets.environment}>
            <Select
              label={t.sets.environment}
              value={render.environment.preset}
              options={environmentPresets.map((p) => ({ value: p, title: t.sets.environments[p] }))}
              onChange={(preset) => void dispatch('render.set_settings', { environment: { preset } })}
            />
          </Labeled>
          <div className="flex items-center justify-between">
            <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.sets.sun}</span>
            <Switch label={t.sets.sun} checked={render.sun.enabled} onChange={(enabled) => void dispatch('render.set_settings', { sun: { enabled } })} />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Labeled label={t.sets.sunAzimuth}>
              <NumberField label={t.sets.sunAzimuth} value={render.sun.azimuth} min={-360} max={360} onCommit={(azimuth) => void dispatch('render.set_settings', { sun: { azimuth } })} />
            </Labeled>
            <Labeled label={t.sets.sunElevation}>
              <NumberField label={t.sets.sunElevation} value={render.sun.elevation} min={0} max={90} onCommit={(elevation) => void dispatch('render.set_settings', { sun: { elevation } })} />
            </Labeled>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.sets.groundPlane}</span>
            <Switch label={t.sets.groundPlane} checked={render.ground.type === 'plane'} onChange={(on) => void dispatch('render.set_settings', { ground: { type: on ? 'plane' : 'none' } })} />
          </div>
        </Section>

        <Section title={t.sets.params}>
          {set.params.map((d) => (
            <div key={d.name} className={rowClass}>
              <span className="min-w-0 flex-1 truncate text-text">{d.name}</span>
              <span className="shrink-0 text-faint">{t.sets.types[d.type]}</span>
              <Tip label={t.sets.remove(d.name)}>
                <button aria-label={t.sets.remove(d.name)} className={iconButtonClass} onClick={() => void dispatch('set.remove_param', { name: d.name })}>
                  <Trash2 size={13} strokeWidth={1.75} />
                </button>
              </Tip>
            </div>
          ))}
          <div className="grid grid-cols-[1fr_auto] gap-1.5">
            <TextField label={t.sets.paramName} placeholder={t.sets.paramName} value={param.name} onCommit={(name) => setParam((p) => ({ ...p, name }))} />
            <Select label={t.sets.paramType} value={param.type} options={setParamTypes.map((type) => ({ value: type, title: t.sets.types[type] }))} onChange={(type) => setParam((p) => ({ ...p, type }))} />
          </div>
          <button className={buttonClass} disabled={!param.name.trim()} onClick={() => void dispatch('set.define_param', { name: param.name.trim(), type: param.type }).then(() => setParam({ name: '', type: param.type }))}>
            <Plus size={13} /> {t.sets.addParam}
          </button>
        </Section>

        <Section title={t.sets.outputs}>
          <TextField label={t.sets.outputName} placeholder={t.sets.outputName} value={output} onCommit={setOutput} />
          <div className="flex flex-wrap gap-1.5">
            <button className={buttonClass} onClick={() => void dispatch('set.add_camera', { name: outputName(`${t.sets.cameras} ${set.cameras.length + 1}`) })}>
              <Camera size={13} /> {t.sets.addCameraFromView}
            </button>
            <button
              className={buttonClass}
              onClick={() => (state.activeId ? void dispatch('set.add_anchor', { name: outputName(state.objects[state.activeId].name), objectId: state.activeId }) : notifyInfo(t.sets.needActive))}
            >
              <MapPin size={13} /> {t.sets.addAnchorFromObject}
            </button>
            <button
              className={buttonClass}
              onClick={() => void dispatch('set.add_clip', { name: outputName(`${t.sets.clips} ${set.clips.length + 1}`), from: 0, to: Math.max(0, (state.animation?.frameCount ?? 1) - 1) })}
            >
              <Plus size={13} /> {t.sets.addClip}
            </button>
          </div>
          {(
            [
              ['camera', t.sets.cameras, set.cameras.map((c) => c.name)],
              ['anchor', t.sets.anchors, set.anchors.map((a) => a.name)],
              ['clip', t.sets.clips, set.clips.map((c) => `${c.name}`)],
            ] as const
          ).map(([kind, title, names]) =>
            names.length === 0 ? null : (
              <div key={kind}>
                <div className="mb-0.5 text-[calc(11.5px*var(--font-scale))] text-faint">{title}</div>
                {names.map((name) => (
                  <div key={name} className={rowClass}>
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <Tip label={t.sets.remove(name)}>
                      <button aria-label={t.sets.remove(name)} className={iconButtonClass} onClick={() => void dispatch('set.remove_output', { kind, name })}>
                        <Trash2 size={13} strokeWidth={1.75} />
                      </button>
                    </Tip>
                  </div>
                ))}
              </div>
            ),
          )}
        </Section>

        <Section title={t.sets.rules}>
          {set.rules.map((r, i) => (
            <div key={i} className={rowClass}>
              <span className="min-w-0 flex-1 truncate" title={`${r.when} → ${r.action} ${r.ids?.join(', ') ?? JSON.stringify(r.meta ?? {})}`}>
                {r.when} → {t.sets.actions[r.action]} {r.ids?.join(', ') ?? JSON.stringify(r.meta ?? {})}
              </span>
              <button aria-label={t.sets.remove(r.when)} className={iconButtonClass} onClick={() => void dispatch('set.remove_rule', { index: i })}>
                <Trash2 size={13} strokeWidth={1.75} />
              </button>
            </div>
          ))}
          <Labeled label={t.sets.when}>
            <TextField label={t.sets.when} placeholder="gerodeteRegionen has Sauerland" value={rule.when} onCommit={(when) => setRule((r) => ({ ...r, when }))} />
          </Labeled>
          <Labeled label={t.sets.targets}>
            <TextField label={t.sets.targets} placeholder="Baum *" value={rule.ids} onCommit={(ids) => setRule((r) => ({ ...r, ids }))} />
          </Labeled>
          <div className="grid grid-cols-2 gap-1.5">
            <Select label={t.sets.action} value={rule.action} options={setRuleActions.map((a) => ({ value: a, title: t.sets.actions[a] }))} onChange={(action) => setRule((r) => ({ ...r, action }))} />
            <TextField label={t.sets.value} placeholder={rule.action === 'color' ? '#d64541' : rule.action === 'raise' ? '1' : ''} value={rule.value} onCommit={(value) => setRule((r) => ({ ...r, value }))} />
          </div>
          <button
            className={buttonClass}
            disabled={!rule.when.trim() || !rule.ids.trim()}
            onClick={() =>
              void dispatch('set.add_rule', {
                when: rule.when.trim(),
                ids: rule.ids.split(',').map((s) => s.trim()).filter(Boolean),
                action: rule.action,
                ...(rule.action === 'color' ? { value: rule.value.trim() } : rule.action === 'raise' ? { value: Number(rule.value) } : {}),
              })
            }
          >
            <Plus size={13} /> {t.sets.addRule}
          </button>
          <p className={hintClass}>{t.sets.ruleHint}</p>
        </Section>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------- map editor

/** The map editor: style, regions (colour, raise, objects inside), markers and mountains. */
export function MapEditorPanel() {
  const t = useT();
  const state = useApp(selectDocState);
  const map = state.set?.map;
  const regions = map ? Object.values(map.regions) : [];
  return (
    <section aria-label={t.sets.map} className="flex min-h-0 min-w-0 flex-col border-t border-line">
      <PanelHeader title={t.sets.map}>
        <Tip label={t.sets.importGeojson}>
          <button aria-label={t.sets.importGeojson} className={iconButtonClass} onClick={() => void importGeoJsonFile().catch(notifyError)}>
            <Upload size={14} strokeWidth={1.75} />
          </button>
        </Tip>
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!map || regions.length === 0 ? (
          <Section title={t.sets.regions}>
            <p className={hintClass}>{map ? t.sets.noMap : t.sets.notMap}</p>
            <button className={buttonClass} onClick={() => void importGeoJsonFile().catch(notifyError)}>
              <Upload size={13} /> {t.sets.importGeojson}
            </button>
          </Section>
        ) : (
          <>
            <Section title={t.sets.style}>
              <Select label={t.sets.style} value={map.style} options={mapStyles.map((s) => ({ value: s, title: t.sets.styles[s] }))} onChange={(style) => void dispatch('map.style', { style })} />
            </Section>
            <Section title={`${t.sets.regions} (${regions.length})`}>
              {regions.map((region) => (
                <div key={region.name} className="flex min-w-0 items-center gap-1.5">
                  <input
                    type="color"
                    aria-label={`${t.sets.color}: ${region.name}`}
                    value={region.color}
                    className="h-6 w-7 shrink-0 cursor-pointer rounded bg-transparent"
                    onChange={(e) => void dispatch('map.region_set', { region: region.name, color: e.currentTarget.value })}
                  />
                  <button className="min-w-0 flex-1 truncate text-left text-[calc(12.5px*var(--font-scale))] text-dim hover:text-text" onClick={() => void dispatch('scene.select', { ids: [region.objectId] })}>
                    {region.name}
                  </button>
                  <div className="w-16 shrink-0">
                    <NumberField label={`${t.sets.raise}: ${region.name}`} value={region.raise} step={0.1} onCommit={(raise) => void dispatch('map.region_set', { region: region.name, raise })} />
                  </div>
                  <Tip label={t.sets.selectObjects}>
                    <button aria-label={t.sets.selectObjects} className={iconButtonClass} onClick={() => void dispatch('map.region_objects', { region: region.name, select: true })}>
                      <SquareDashedMousePointer size={13} strokeWidth={1.75} />
                    </button>
                  </Tip>
                  <Tip label={t.sets.addMarker}>
                    <button
                      aria-label={t.sets.addMarker}
                      className={iconButtonClass}
                      onClick={() => {
                        const [x, z] = regionCentroid(region.rings);
                        void dispatch('map.add_marker', { kind: 'pin', ...markerAt(x, z, state, region.objectId), label: region.name });
                      }}
                    >
                      <MapPin size={13} strokeWidth={1.75} />
                    </button>
                  </Tip>
                </div>
              ))}
            </Section>
            <Section title={`${t.sets.addMarker} / ${t.sets.addMountain}`}>
              <div className="flex flex-wrap gap-1.5">
                {markerKinds.map((kind) => (
                  <button key={kind} className={buttonClass} onClick={() => void dispatch('map.add_marker', { kind, ...centre(state) })}>
                    <MapPin size={13} /> {t.sets.markers[kind]}
                  </button>
                ))}
                <button className={buttonClass} onClick={() => void dispatch('map.add_mountain', centre(state))}>
                  <Mountain size={13} /> {t.sets.addMountain}
                </button>
              </div>
            </Section>
          </>
        )}
      </div>
    </section>
  );
}

/** A marker on top of a region: its centre at the height of the region's slab. */
function markerAt(x: number, z: number, state: ReturnType<typeof selectDocState>, slabId: string): { position: [number, number, number] } {
  const slab = state.objects[slabId];
  let top = 0;
  if (slab) for (let i = 1; i < slab.mesh.positions.length; i += 3) top = Math.max(top, slab.mesh.positions[i]);
  return { position: [x, top + (slab?.transform.position[1] ?? 0), z] };
}

/** Where new markers go: on the active object, or else the map centre (lonLat of the projection centre). */
function centre(state: ReturnType<typeof selectDocState>): { lonLat?: [number, number]; position?: [number, number, number] } {
  const active = state.activeId ? state.objects[state.activeId] : undefined;
  const region = active?.meta?.mapRegion ? state.set?.map?.regions[String(active.meta.mapRegion)] : undefined;
  if (region) return markerAt(...regionCentroid(region.rings), state, region.objectId);
  const c = state.set?.map?.center;
  return c ? { lonLat: [c[0], c[1]] } : { position: [0, 0, 0] };
}

// ------------------------------------------------------------------------------------------- zoom chain

interface StepDraft {
  set: string;
  anchor: string;
}

/** The zoom chain editor: the scales in order, timing, and the button that writes the camera move. */
export function ZoomChainPanel() {
  const t = useT();
  const sets = useKnownSets();
  const chain = useApp((s) => selectDocState(s).zoomChain);
  const docId = useApp((s) => s.activeDocId);
  const [steps, setSteps] = useState<StepDraft[]>(() => chain?.steps.map((s) => ({ set: s.set, anchor: s.anchor ?? '' })) ?? [{ set: '', anchor: '' }]);
  const [timing, setTiming] = useState(() => ({ from: chain?.from ?? frameOf(docId), duration: chain?.duration ?? 8, startAltitude: chain?.startAltitude ?? 4, tilt: chain?.tilt ?? 25 }));
  const update = (i: number, change: Partial<StepDraft>) => setSteps((list) => list.map((s, k) => (k === i ? { ...s, ...change } : s)));
  const ready = steps.length > 0 && steps.every((s) => s.set);
  const generate = async () => {
    const result = (await dispatch('zoom.chain', { steps: steps.map((s) => ({ set: s.set, ...(s.anchor.trim() ? { anchor: s.anchor.trim() } : {}) })), ...timing })) as { frames: number; switches: unknown[] } | undefined;
    if (result) notifySuccess(t.sets.zoom, t.sets.generated(result.frames, result.switches.length));
  };
  return (
    <section aria-label={t.sets.zoom} className="flex min-h-0 min-w-0 flex-col border-t border-line">
      <PanelHeader title={t.sets.zoom} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section
          title={t.sets.steps}
          actions={
            <button className={`${buttonClass} h-6 px-2`} onClick={() => setSteps((list) => [...list, { set: '', anchor: '' }])}>
              <Plus size={13} /> {t.sets.addStep}
            </button>
          }
        >
          {steps.map((step, i) => (
            <div key={i} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-1.5 gap-y-1">
              <span className="tnum w-4 text-[calc(12px*var(--font-scale))] text-faint">{i + 1}</span>
              <Select label={t.sets.pickSet} value={step.set} options={sets.map((s) => ({ value: s.path, title: s.name }))} onChange={(set) => update(i, { set })} />
              <button aria-label={t.sets.remove(String(i + 1))} className={iconButtonClass} onClick={() => setSteps((list) => list.filter((_, k) => k !== i))}>
                <Trash2 size={13} strokeWidth={1.75} />
              </button>
              <span />
              <TextField label={t.sets.anchor} placeholder={t.sets.anchorHint} value={step.anchor} onCommit={(anchor) => update(i, { anchor })} />
              <span />
            </div>
          ))}
        </Section>
        <Section title={t.sets.duration}>
          <div className="grid grid-cols-2 gap-1.5">
            <Labeled label={t.sets.from}>
              <NumberField label={t.sets.from} value={timing.from} min={0} onCommit={(from) => setTiming((v) => ({ ...v, from }))} />
            </Labeled>
            <Labeled label={t.sets.duration}>
              <NumberField label={t.sets.duration} value={timing.duration} min={0.1} step={0.5} onCommit={(duration) => setTiming((v) => ({ ...v, duration }))} />
            </Labeled>
            <Labeled label={t.sets.startAltitude}>
              <NumberField label={t.sets.startAltitude} value={timing.startAltitude} min={0.01} onCommit={(startAltitude) => setTiming((v) => ({ ...v, startAltitude }))} />
            </Labeled>
            <Labeled label={t.sets.tilt}>
              <NumberField label={t.sets.tilt} value={timing.tilt} min={0} max={80} onCommit={(tilt) => setTiming((v) => ({ ...v, tilt }))} />
            </Labeled>
          </div>
          <button className={buttonClass} disabled={!ready} onClick={() => void generate()}>
            {t.sets.generate}
          </button>
          <p className={hintClass}>{t.sets.cutNote}</p>
        </Section>
      </div>
    </section>
  );
}
