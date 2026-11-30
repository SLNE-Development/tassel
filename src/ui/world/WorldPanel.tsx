import { PanelRightClose, Trash2 } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { execute, selectDocState, useApp } from '../../app/store';
import { roadProfiles, surfaceLayers } from '../../core/world/types';
import { useT } from '../../i18n';
import { PickMenu, Segmented, Switch } from '../controls';
import { ScrubField } from '../ScrubField';
import { Tip } from '../Tip';
import { notifyError, notifySuccess } from '../toast';
import { finishDraft, setWorldPanelOpen, setWorldTool, useWorldUi, type WorldTool } from './worldUi';

const iconButton = 'flex size-6.5 shrink-0 items-center justify-center rounded-md text-dim hover:bg-raised hover:text-text';
const button = 'h-7 rounded-md bg-raised px-2.5 text-[calc(12px*var(--font-scale))] text-text ring-1 ring-line ring-inset hover:ring-line-strong disabled:opacity-40';
const small = 'text-[calc(11.5px*var(--font-scale))] text-faint';
const rowClass = 'flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[calc(12px*var(--font-scale))] text-dim hover:bg-raised';

const run = (id: string, params?: unknown) => execute(id, params).catch(notifyError);

/** A number field in the panel's look. */
function Num({ color = 'var(--dim)', ...props }: Omit<ComponentProps<typeof ScrubField>, 'color'> & { color?: string }) {
  return <ScrubField color={color} {...props} />;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 border-t border-line px-3 py-2.5">
      <h3 className="text-[calc(11.5px*var(--font-scale))] font-semibold tracking-wide text-faint uppercase">{title}</h3>
      {children}
    </section>
  );
}

function Remove({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <Tip label={label}>
      <button aria-label={label} className={iconButton} onClick={onClick}>
        <Trash2 size={13} strokeWidth={1.75} />
      </button>
    </Tip>
  );
}

/**
 * The World panel: viewport tools (road nodes, terrain brush, river / lake / block outlines) and forms
 * for everything the world_* / road_* / terrain_* / water_* / building_* tools do.
 */
export function WorldPanel() {
  const t = useT();
  const ui = useWorldUi();
  const world = useApp((app) => selectDocState(app).world);
  const [terrainForm, setTerrainForm] = useState({ size: 400, resolution: 80, height: 0, hills: 0 });
  const [report, setReport] = useState<string[] | null>(null);
  const nodes = world?.roads?.nodes ?? [];
  const edges = world?.roads?.edges ?? [];
  const drawing = ui.tool === 'river' || ui.tool === 'lake' || ui.tool === 'building';

  const toolOptions = (['none', 'road', 'terrain', 'river', 'lake', 'building'] as const).map((value) => ({ value, title: t.world.tools[value] }));

  const checkWorld = async () => {
    try {
      const r = (await execute('world.check')) as {
        inWater: { name: string; water: { water: string } }[];
        offGround: { name: string; gap: number }[];
        blocksInWater: { block: string; water: string }[];
        roadIssues: { message: string }[];
      };
      const lines = [
        ...r.inWater.map((o) => t.world.inWater(o.name, o.water.water)),
        ...r.blocksInWater.map((b) => t.world.blockInWater(b.block, b.water)),
        ...r.offGround.map((o) => t.world.offGround(o.name, o.gap)),
        ...r.roadIssues.map((i) => i.message),
      ];
      setReport(lines.length ? lines : [t.world.allGood]);
    } catch (error) {
      notifyError(error);
    }
  };

  const checkRoads = async () => {
    try {
      const r = (await execute('road.check')) as { issues: { message: string }[] };
      setReport(r.issues.length ? r.issues.map((i) => i.message) : [t.world.noIssues]);
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <aside aria-label={t.world.title} className="flex min-h-0 min-w-0 flex-col border-l border-line bg-panel">
      <header className="flex h-8 shrink-0 items-center justify-between pr-1.5 pl-3">
        <h2 className="text-[calc(12px*var(--font-scale))] font-semibold text-dim">{t.world.title}</h2>
        <Tip label={t.world.close}>
          <button aria-label={t.world.close} className={iconButton} onClick={() => setWorldPanelOpen(false)}>
            <PanelRightClose size={14} strokeWidth={1.75} />
          </button>
        </Tip>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        <div className="flex flex-col gap-1.5 px-3 pb-2.5">
          <Segmented<WorldTool> label={t.world.tool} value={ui.tool} options={toolOptions} onChange={setWorldTool} />
          <p className={small}>{t.world.toolHints[ui.tool]}</p>
          {drawing && (
            <div className="flex items-center gap-1.5">
              <span className={`${small} flex-1`}>{t.world.points(ui.draft.length)}</span>
              <button className={button} onClick={() => useWorldUi.setState({ draft: [] })} disabled={ui.draft.length === 0}>
                {t.world.discard}
              </button>
              <button className={button} onClick={() => void finishDraft()} disabled={ui.draft.length < (ui.tool === 'river' ? 2 : 3)}>
                {ui.tool === 'river' ? t.world.finishRiver : ui.tool === 'lake' ? t.world.finishLake : t.world.finishBlock}
              </button>
            </div>
          )}
          <p className={small}>{t.world.generatedNote}</p>
        </div>

        <Section title={t.world.roads}>
          <PickMenu label={t.world.profile} value={ui.profile} placeholder={t.world.profile} options={roadProfiles.map((p) => ({ value: p, title: t.world.profiles[p] }))} onChange={(profile) => useWorldUi.setState({ profile })} />
          <Segmented
            label={t.world.nodeKind}
            value={ui.nodeKind}
            options={(['junction', 'roundabout', 'open'] as const).map((value) => ({ value, title: t.world.nodeKinds[value] }))}
            onChange={(nodeKind) => useWorldUi.setState({ nodeKind })}
          />
          <div className="flex gap-1.5">
            <Tip label={t.world.newChainHint}>
              <button className={button} onClick={() => useWorldUi.setState({ lastNode: null })}>
                {t.world.newChain}
              </button>
            </Tip>
            <button className={button} onClick={() => void checkRoads()}>
              {t.world.check}
            </button>
          </div>
          {nodes.length === 0 && <p className={small}>{t.world.noRoads}</p>}
          {nodes.length > 0 && <p className={small}>{t.world.nodes}</p>}
          {nodes.map((n) => (
            <div key={n.id} className={`${rowClass} ${ui.lastNode === n.id ? 'bg-accent/12' : ''}`}>
              <button className="w-10 shrink-0 truncate text-left text-text" title={n.id} onClick={() => useWorldUi.setState({ lastNode: n.id })}>
                {n.id}
              </button>
              <div className="min-w-0 flex-1">
                <Num color="var(--axis-x)" label="X" ariaLabel={`${n.id} X`} value={n.x} step={1} onCommit={(x) => void run('road.update_node', { id: n.id, x })} />
              </div>
              <div className="min-w-0 flex-1">
                <Num color="var(--axis-z)" label="Z" ariaLabel={`${n.id} Z`} value={n.z} step={1} onCommit={(z) => void run('road.update_node', { id: n.id, z })} />
              </div>
              <div className="w-[84px] shrink-0">
                <PickMenu
                  label={t.world.nodeKind}
                  value={n.kind}
                  placeholder={t.world.nodeKind}
                  options={(['junction', 'roundabout', 'open'] as const).map((value) => ({ value, title: t.world.nodeKinds[value] }))}
                  onChange={(kind) => void run('road.update_node', { id: n.id, kind })}
                />
              </div>
              <Remove label={t.world.remove} onClick={() => void run('road.remove_node', { id: n.id })} />
            </div>
          ))}
          {edges.length > 0 && <p className={small}>{t.world.edges}</p>}
          {edges.map((e) => (
            <div key={e.id} className={rowClass}>
              <span className="w-12 shrink-0 truncate text-text" title={e.id}>
                {e.id}
              </span>
              <div className="min-w-0 flex-1">
                <PickMenu
                  label={t.world.profile}
                  value={e.profile}
                  placeholder={t.world.profile}
                  options={roadProfiles.map((p) => ({ value: p, title: t.world.profiles[p] }))}
                  onChange={(profile) => void run('road.update_edge', { id: e.id, profile })}
                />
              </div>
              <Tip label={t.world.curve}>
                <span className="w-16 shrink-0">
                  <Num
                    label="⌒"
                    ariaLabel={t.world.curve}
                    value={e.curve?.arc ?? 0}
                    step={1}
                    onCommit={(arc) => void run('road.update_edge', { id: e.id, curve: arc === 0 ? null : { arc } })}
                  />
                </span>
              </Tip>
              <Remove label={t.world.remove} onClick={() => void run('road.remove_edge', { id: e.id })} />
            </div>
          ))}
        </Section>

        <Section title={t.world.terrain}>
          {world?.terrain ? (
            <div className="flex items-center gap-1.5">
              <span className={`${small} flex-1`}>{t.world.terrainInfo(world.terrain.size, world.terrain.resolution)}</span>
              <Remove label={t.world.remove} onClick={() => void run('terrain.remove')} />
            </div>
          ) : (
            <p className={small}>{t.world.noTerrain}</p>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            <Num label={t.world.size} ariaLabel={t.world.size} value={terrainForm.size} step={10} min={10} max={20000} onCommit={(size) => setTerrainForm({ ...terrainForm, size })} />
            <Num label={t.world.resolution} ariaLabel={t.world.resolution} value={terrainForm.resolution} step={1} min={2} max={256} integer onCommit={(resolution) => setTerrainForm({ ...terrainForm, resolution })} />
            <Num label={t.world.height} ariaLabel={t.world.height} value={terrainForm.height} step={0.5} onCommit={(height) => setTerrainForm({ ...terrainForm, height })} />
            <Num label={t.world.hills} ariaLabel={t.world.hills} value={terrainForm.hills} step={0.5} min={0} onCommit={(hills) => setTerrainForm({ ...terrainForm, hills })} />
          </div>
          <button
            className={button}
            onClick={() =>
              void run('terrain.create', {
                size: terrainForm.size,
                resolution: terrainForm.resolution,
                height: terrainForm.height,
                ...(terrainForm.hills > 0 ? { hills: { amplitude: terrainForm.hills, scale: 80 } } : {}),
              })
            }
          >
            {t.world.create}
          </button>
          <p className={small}>{t.world.brush}</p>
          <Segmented
            label={t.world.brush}
            value={ui.brush.mode}
            options={(['height', 'flatten', 'smooth', 'layer'] as const).map((value) => ({ value, title: t.world.modes[value] }))}
            onChange={(mode) => useWorldUi.setState({ brush: { ...ui.brush, mode } })}
          />
          <div className="grid grid-cols-2 gap-1.5">
            <Num label={t.world.radius} ariaLabel={t.world.radius} value={ui.brush.radius} step={1} min={0.5} onCommit={(radius) => useWorldUi.setState({ brush: { ...ui.brush, radius } })} />
            <Num label={t.world.strength} ariaLabel={t.world.strength} value={ui.brush.strength} step={0.1} onCommit={(strength) => useWorldUi.setState({ brush: { ...ui.brush, strength } })} />
          </div>
          {ui.brush.mode === 'layer' && (
            <PickMenu
              label={t.world.layer}
              value={ui.brush.layer}
              placeholder={t.world.layer}
              options={surfaceLayers.map((value) => ({ value, title: t.world.layers[value] }))}
              onChange={(layer) => useWorldUi.setState({ brush: { ...ui.brush, layer } })}
            />
          )}
        </Section>

        <Section title={t.world.water}>
          <div className="grid grid-cols-2 gap-1.5">
            <Num label={t.world.width} ariaLabel={t.world.width} value={ui.river.width} step={1} min={1} onCommit={(width) => useWorldUi.setState({ river: { ...ui.river, width } })} />
            <Num label={t.world.depth} ariaLabel={t.world.depth} value={ui.river.depth} step={0.5} min={0.2} onCommit={(depth) => useWorldUi.setState({ river: { ...ui.river, depth } })} />
          </div>
          <Segmented
            label={t.world.bank}
            value={ui.river.bank}
            options={(['boeschung', 'kai'] as const).map((value) => ({ value, title: t.world.banks[value] }))}
            onChange={(bank) => useWorldUi.setState({ river: { ...ui.river, bank } })}
          />
          {(world?.water ?? []).length === 0 && <p className={small}>{t.world.noWater}</p>}
          {(world?.water ?? []).map((w) => (
            <div key={w.id} className={rowClass}>
              <span className="min-w-0 flex-1 truncate text-text">
                {w.id} · {w.kind === 'river' ? t.world.tools.river : t.world.tools.lake} · {t.world.banks[w.bank]}
              </span>
              <Remove label={t.world.remove} onClick={() => void run('water.remove', { id: w.id })} />
            </div>
          ))}
        </Section>

        <Section title={t.world.buildings}>
          <div className="grid grid-cols-2 gap-1.5">
            <Num label={t.world.floors} ariaLabel={t.world.floors} value={ui.building.floors} step={1} min={1} max={60} integer onCommit={(floors) => useWorldUi.setState({ building: { ...ui.building, floors } })} />
            <div className="flex items-center gap-1.5">
              <Switch checked={ui.building.courtyard} label={t.world.courtyard} onChange={(courtyard) => useWorldUi.setState({ building: { ...ui.building, courtyard } })} />
              <span className={small}>{t.world.courtyard}</span>
            </div>
          </div>
          <Segmented
            label={t.world.roof}
            value={ui.building.roof}
            options={(['flat', 'gable', 'hip'] as const).map((value) => ({ value, title: t.world.roofs[value] }))}
            onChange={(roof) => useWorldUi.setState({ building: { ...ui.building, roof } })}
          />
          <PickMenu
            label={t.world.facade}
            value={ui.building.facadeStyle}
            placeholder={t.world.facade}
            options={(['altbau', 'gruenderzeit', 'nachkrieg', 'plattenbau', 'modern'] as const).map((value) => ({ value, title: t.world.facades[value] }))}
            onChange={(facadeStyle) => useWorldUi.setState({ building: { ...ui.building, facadeStyle } })}
          />
          {(world?.buildingBlocks ?? []).length === 0 && <p className={small}>{t.world.noBlocks}</p>}
          {(world?.buildingBlocks ?? []).map((b) => (
            <div key={b.id} className={rowClass}>
              <span className="min-w-0 flex-1 truncate text-text">
                {b.id} · {t.world.blockInfo(b.floors)} · {t.world.facades[b.facadeStyle]}
              </span>
              <Remove label={t.world.remove} onClick={() => void run('building.remove_block', { id: b.id })} />
            </div>
          ))}
        </Section>

        <Section title={t.world.checks}>
          <div className="flex flex-wrap gap-1.5">
            <button className={button} onClick={() => void checkWorld()}>
              {t.world.checkWorld}
            </button>
            <button className={button} onClick={() => void run('world.snap_to_terrain').then((r) => r && notifySuccess(t.world.snap))}>
              {t.world.snap}
            </button>
            <button className={button} onClick={() => void run('world.regenerate')}>
              {t.world.regenerate}
            </button>
          </div>
          {report && (
            <ul className="flex flex-col gap-0.5">
              {report.map((line, i) => (
                <li key={i} className="text-[calc(11.5px*var(--font-scale))] text-dim">
                  {line}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </aside>
  );
}
