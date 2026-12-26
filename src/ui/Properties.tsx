import { useId, useMemo, useRef } from 'react';
import { selectDocState, useApp } from '../app/store';
import { meshStats } from '../core/mesh/polymesh';
import { evaluateObject } from '../core/modifiers/evaluate';
import type { PolyMesh, Transform, Vec3 } from '../core/types';
import { useT } from '../i18n';
import { dispatch } from './actions';
import { useShortcutLabel } from './useShortcutLabel';
import { Switch } from './controls';
import { useIsMinecraft } from './format';
import { useLiveEdit } from './live';
import { MinecraftProperties } from './minecraft/MinecraftProperties';
import { Modifiers } from './Modifiers';
import { PanelHeader } from './layout/PanelHeader';
import { Tip } from './Tip';
import { BoneSection } from './rig/BoneSection';
import { ObjectExtras } from './scene/ObjectExtras';
import { ParentSection, TransformSpaceSwitch } from './scene/ParentSection';
import { transformIn } from './scene/parentLogic';
import { useSpaceOf } from './scene/parentUi';
import { ScrubField } from './ScrubField';
import { elementCounts } from './StatusBar';
import { XyzRow } from './XyzRow';

const rows: { key: keyof Transform; unit: string; step: number; length?: true }[] = [
  { key: 'position', unit: 'm', step: 0.01, length: true },
  { key: 'rotation', unit: '°', step: 0.5 },
  { key: 'scale', unit: '×', step: 0.01 },
];

function NameField({ id, name }: { id: string; name: string }) {
  const reverting = useRef(false);
  const t = useT();
  return (
    <input
      // Remount when the name changes from outside (undo, MCP), so the field never shows a stale value.
      key={name}
      aria-label={t.common.name}
      defaultValue={name}
      spellCheck={false}
      className="h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(13px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent"
      onBlur={(e) => {
        const next = e.currentTarget.value.trim();
        if (reverting.current || !next) e.currentTarget.value = name;
        else if (next !== name) void dispatch('scene.rename_object', { id, name: next });
        reverting.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          reverting.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function TransformRows({ id }: { id: string }) {
  // A child shows (and edits) its values relative to its parent unless World is chosen.
  const { space, parented } = useSpaceOf(id);
  const transform = useApp((s) => transformIn(selectDocState(s), id, space));
  const live = useLiveEdit();
  const t = useT();
  if (!transform) return null;
  const params = (key: keyof Transform, i: number, value: number) => {
    const next = [...transform[key]] as Vec3;
    next[i] = value;
    return { items: [{ id, [key]: next }], ...(space === 'local' ? { space } : {}) };
  };
  return (
    <div className="flex flex-col gap-1.5">
      {parented && <TransformSpaceSwitch id={id} />}
      {rows.map(({ key, unit, step, length }) => (
        <XyzRow
          key={key}
          title={t.properties[key]}
          unit={unit}
          length={length}
          values={transform[key]}
          step={step}
          onCommit={(i, value) => void dispatch('scene.set_transform', params(key, i, value))}
          onScrub={(i, value) => live.scrub('scene.set_transform', params(key, i, value))}
          onScrubEnd={live.end}
        />
      ))}
    </div>
  );
}

function MeshStats({ mesh }: { mesh: PolyMesh }) {
  const stats = useMemo(() => meshStats(mesh), [mesh]);
  const t = useT();
  const items = [
    [t.properties.vertices, stats.vertices],
    [t.properties.edges, stats.edges],
    [t.properties.faces, stats.faces],
    [t.properties.triangles, stats.triangles],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[calc(12.5px*var(--font-scale))]">
      {items.map(([title, count]) => (
        <div key={title} className="flex items-baseline justify-between">
          <dt className="text-dim">{title}</dt>
          <dd className="tnum text-text">{count.toLocaleString(t.locale)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the modifiers make of the mesh, when they change it. */
function EvaluatedStats({ id, mesh }: { id: string; mesh: PolyMesh }) {
  const evaluated = useApp((s) => (selectDocState(s).objects[id] ? evaluateObject(selectDocState(s), id).mesh : mesh));
  const t = useT();
  if (evaluated === mesh) return null;
  const n = (value: number) => value.toLocaleString(t.locale);
  return (
    <div className="mt-2 text-[calc(12.5px*var(--font-scale))]">
      <div className="mb-1 text-[calc(12px*var(--font-scale))] text-faint">{t.properties.withModifiers}</div>
      <dl className="grid grid-cols-2 gap-x-4">
        {(
          [
            [t.properties.vertices, evaluated.positions.length / 3],
            [t.properties.faces, evaluated.faces.length],
          ] as const
        ).map(([title, count]) => (
          <div key={title} className="flex items-baseline justify-between">
            <dt className="text-dim">{title}</dt>
            <dd className="tnum text-text">{n(count)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Edit mode: how much of the mesh is selected. */
function ElementSelection({ mesh }: { mesh: PolyMesh }) {
  const edit = useApp((s) => selectDocState(s).edit);
  const counts = useMemo(() => (edit ? elementCounts(edit, mesh) : null), [edit, mesh]);
  const t = useT();
  if (!edit || !counts) return null;
  return (
    <div className="flex items-baseline justify-between rounded-md bg-ink px-2 py-1.5 text-[calc(12.5px*var(--font-scale))] ring-1 ring-line ring-inset">
      <span className="text-dim">{t.properties.selected}</span>
      <span className="tnum">
        <span className={counts.selected ? 'text-accent' : 'text-text'}>{counts.selected.toLocaleString(t.locale)}</span>
        <span className="text-faint">{t.properties.of}</span>
        <span className="text-text">
          {counts.total.toLocaleString(t.locale)} {t.elements[edit.elementMode].of(counts.total)}
        </span>
      </span>
    </div>
  );
}

/** The angle that Auto Smooth starts with when it is switched on. */
export const DEFAULT_AUTO_SMOOTH = 30;

/**
 * Shade Smooth and how smooth normals are averaged: Auto Smooth with its angle, and Weighted Normals. The two only
 * act while smooth is on, so they are shown only then. Every change is one `scene.set_smooth`, so one undo step;
 * scrubbing the angle is one step per drag.
 */
export function ShadingControls({ id }: { id: string }) {
  const smooth = useApp((s) => selectDocState(s).objects[id]?.smooth ?? false);
  const autoSmooth = useApp((s) => selectDocState(s).objects[id]?.autoSmooth);
  const weighted = useApp((s) => selectDocState(s).objects[id]?.weightedNormals ?? false);
  // A placed asset takes its shading from the asset (and scene.set_smooth refuses it): show it, but do not offer to edit it.
  const placed = useApp((s) => selectDocState(s).objects[id]?.asset !== undefined);
  const hintId = useId();
  const describedBy = placed ? hintId : undefined;
  const live = useLiveEdit();
  const t = useT();
  const set = (params: { smooth?: boolean; autoSmooth?: number | null; weightedNormals?: boolean }) => ({ ids: [id], ...params });
  const label = 'text-[calc(12.5px*var(--font-scale))] text-dim';
  return (
    <div className="mt-2.5 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className={label}>{t.properties.smooth}</span>
        <Switch label={t.properties.smooth} checked={smooth} disabled={placed} describedBy={describedBy} onChange={(next) => void dispatch('scene.set_smooth', set({ smooth: next }))} />
      </div>
      {placed && (
        <p id={hintId} className="text-[calc(12px*var(--font-scale))] leading-relaxed text-faint">
          {t.properties.shadingFromAsset}
        </p>
      )}
      {smooth && (
        <>
          <div className="flex items-center justify-between">
            <span className={label}>{t.properties.autoSmooth}</span>
            <Switch
              label={t.properties.autoSmooth}
              checked={autoSmooth !== undefined}
              disabled={placed}
              describedBy={describedBy}
              onChange={(next) => void dispatch('scene.set_smooth', set({ autoSmooth: next ? DEFAULT_AUTO_SMOOTH : null }))}
            />
          </div>
          {autoSmooth !== undefined && (
            <ScrubField
              wide
              integer
              // The unit stands in the label, as the header of the Rotation row shows it.
              label={`${t.properties.autoSmoothAngle} °`}
              ariaLabel={t.properties.autoSmoothAngleLabel}
              disabled={placed}
              describedBy={describedBy}
              color="var(--dim)"
              value={autoSmooth}
              step={1}
              min={0}
              max={180}
              onCommit={(value) => void dispatch('scene.set_smooth', set({ autoSmooth: value }))}
              onScrub={(value) => live.scrub('scene.set_smooth', set({ autoSmooth: value }))}
              onScrubEnd={live.end}
            />
          )}
          <div className="flex items-center justify-between">
            <span className={label}>{t.properties.weightedNormals}</span>
            <Switch label={t.properties.weightedNormals} checked={weighted} disabled={placed} describedBy={describedBy} onChange={(next) => void dispatch('scene.set_smooth', set({ weightedNormals: next }))} />
          </div>
        </>
      )}
    </div>
  );
}

function ObjectProperties({ id }: { id: string }) {
  const name = useApp((s) => selectDocState(s).objects[id]?.name ?? '');
  const mesh = useApp((s) => selectDocState(s).objects[id]?.mesh);
  const editing = useApp((s) => selectDocState(s).edit !== null);
  const armature = useApp((s) => selectDocState(s).objects[id]?.armature !== undefined);
  // An empty has no mesh surface or modifiers either (what is drawn for it is a marker).
  const empty = useApp((s) => selectDocState(s).objects[id]?.empty !== undefined);
  const t = useT();
  return (
    <div className="flex flex-col gap-4 px-3 pb-4">
      <NameField id={id} name={name} />
      {/* The transform belongs to object mode; edit mode shows what is selected in the mesh instead. */}
      {editing ? mesh && <ElementSelection mesh={mesh} /> : <TransformRows id={id} />}
      {/* Parent object, scale inheritance (ui/scene). */}
      {!editing && <ParentSection id={id} />}
      {/* The mode and the active bone of an armature (ui/rig); it has no mesh, materials or modifiers to show. */}
      {armature && <BoneSection id={id} />}
      {mesh && !armature && !empty && (
        <div>
          <h3 className="mb-1.5 border-t border-line pt-3 text-[calc(12px*var(--font-scale))] font-semibold text-dim">{t.workbench.panels.surface}</h3>
          <ShadingControls id={id} />
        </div>
      )}
      {!armature && !empty && <Modifiers id={id} />}
      {/* Asset, instance set and metadata (ui/scene). */}
      {!editing && <ObjectExtras id={id} />}
    </div>
  );
}

/** The mesh data of the active object: counts, and what the modifiers make of it. */
export function MeshPanel() {
  const activeId = useApp((s) => selectDocState(s).activeId);
  const mesh = useApp((s) => {
    const state = selectDocState(s);
    const object = state.activeId ? state.objects[state.activeId] : undefined;
    // An armature or an empty has no mesh of its own (what is drawn for it is a marker).
    return object && !object.armature && !object.empty ? object.mesh : undefined;
  });
  const t = useT();
  return (
    <section aria-label={t.workbench.panels.mesh} className="flex min-h-0 min-w-0 flex-col border-t border-line">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-1 px-3 pb-4">
          {activeId && mesh ? (
            <>
              <MeshStats mesh={mesh} />
              <EvaluatedStats id={activeId} mesh={mesh} />
            </>
          ) : (
            <p className="text-[calc(12.5px*var(--font-scale))] leading-relaxed text-faint">{activeId ? t.workbench.panels.noMesh : t.properties.selectHint}</p>
          )}
        </div>
      </div>
    </section>
  );
}

/** The active object's properties (a dockable panel; the paint, pixel and display panels take its place in their workspaces). */
export function Properties() {
  const activeId = useApp((s) => selectDocState(s).activeId);
  const hasObjects = useApp((s) => selectDocState(s).order.length > 0);
  const selected = useApp((s) => selectDocState(s).selection.length);
  const minecraft = useIsMinecraft();
  const t = useT();
  const addKey = useShortcutLabel('add.menu');
  return (
    <section aria-label={minecraft ? t.properties.title : t.workbench.panels.object} className="flex min-h-0 min-w-0 flex-col border-t border-line">
      {/* The fields edit the active object only; say so when more is selected. */}
      {activeId && selected > 1 && (
        <PanelHeader>
          {/* Only a count in the strip (the full sentence would push the tabs out of it); the sentence is its tooltip and name. */}
          <Tip label={t.properties.activeOf(selected)}>
            <span className="tnum min-w-0 truncate rounded-full bg-line px-1.5 text-[calc(11px*var(--font-scale))] text-dim">
              <span aria-hidden>×{selected}</span>
              <span className="sr-only">{t.properties.activeOf(selected)}</span>
            </span>
          </Tip>
        </PanelHeader>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {minecraft ? (
          <MinecraftProperties activeId={activeId} />
        ) : activeId ? (
          <ObjectProperties key={activeId} id={activeId} />
        ) : (
          <p className="px-3 text-[calc(12.5px*var(--font-scale))] leading-relaxed text-faint">
            {hasObjects
              ? t.properties.selectHint
              : t.properties.emptyHint(addKey)}
          </p>
        )}
      </div>
    </section>
  );
}
