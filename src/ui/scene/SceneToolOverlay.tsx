// The viewport tools of instance sets and areas: a layer over the 3D view that takes the pointer while a
// tool is on. Instance brush (paint / erase), lasso selection of instances, and drawing named areas.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { selectDocState, useApp } from '../../app/store';
import { selectInstances } from '../../core/instances/model';
import { getT, useT } from '../../i18n';
import { dispatch } from '../actions';
import { notifyError } from '../toast';
import { NumberField } from './NumberField';
import { activeInstanceSet, setTool, useSceneUi, viewportTools } from './sceneUi';

type Point2 = [number, number];

const inputClass =
  'h-7 min-w-0 rounded-md bg-ink px-2 text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent';
const buttonClass = 'h-7 rounded-md px-2.5 text-[calc(12.5px*var(--font-scale))] font-medium';

const stop = (e: { stopPropagation(): void }) => e.stopPropagation();
/**
 * The toolbars are children of the drawing layer: their pointer and mouse events must not reach it, or it captures
 * the pointer (so the button's click never fires) and draws a point / dab / double-click finish through them.
 */
export const panelEventGuards = { onPointerDown: stop, onPointerMove: stop, onPointerUp: stop, onDoubleClick: stop, onContextMenu: stop } as const;

/** Points spread around `center` within `radius` (golden-angle spiral), for one brush dab. */
function dab(center: Point2, radius: number, spacing: number): Point2[] {
  const count = Math.max(1, Math.min(40, Math.round((Math.PI * radius * radius) / (spacing * spacing * 1.6))));
  const out: Point2[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const turn = Math.random() * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    const r = radius * Math.sqrt((i + 0.5) / count);
    const a = turn + i * golden;
    out.push([center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r]);
  }
  return out;
}

export function AreaPanel({ points, onFinish, onCancel }: { points: number; onFinish(): void; onCancel(): void }) {
  const name = useSceneUi((s) => s.areaName);
  const kind = useSceneUi((s) => s.areaKind);
  const t = useT();
  return (
    <div {...panelEventGuards} className="pointer-events-auto absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-line-strong bg-overlay px-3 py-2 shadow-pop">
      <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.prefabs.areaPoints(points)}</span>
      <input aria-label={t.prefabs.areaName} placeholder={t.prefabs.areaName} className={`${inputClass} w-36`} value={name} onChange={(e) => useSceneUi.setState({ areaName: e.currentTarget.value })} />
      <select aria-label={t.prefabs.areaKind} className={`${inputClass} w-28`} value={kind} onChange={(e) => useSceneUi.setState({ areaKind: e.currentTarget.value })}>
        {(['wald', 'feld', 'wiese', 'sport', 'water'] as const).map((k) => (
          <option key={k} value={k}>
            {t.prefabs.areaKinds[k]}
          </option>
        ))}
      </select>
      <button className={`${buttonClass} text-dim hover:bg-raised hover:text-text`} onClick={onCancel}>
        {t.dialogs.cancel}
      </button>
      <button className={`${buttonClass} bg-accent text-accent-ink disabled:opacity-50`} disabled={points < 3} onClick={onFinish}>
        {t.prefabs.finishArea}
      </button>
    </div>
  );
}

export function BrushPanel() {
  const tool = useSceneUi((s) => s.tool);
  const radius = useSceneUi((s) => s.brushRadius);
  const spacing = useSceneUi((s) => s.brushSpacing);
  const t = useT();
  return (
    <div {...panelEventGuards} className="pointer-events-auto absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-line-strong bg-overlay px-3 py-2 text-[calc(12.5px*var(--font-scale))] shadow-pop">
      <span className="font-medium text-text">{tool === 'erase' ? t.prefabs.erase : tool === 'lasso' ? t.prefabs.lasso : t.prefabs.brush}</span>
      <span className="text-faint">{tool === 'lasso' ? t.prefabs.lassoHint : t.prefabs.brushHint}</span>
      {tool !== 'lasso' && (
        <>
          <label className="flex items-center gap-1 text-dim">
            {t.prefabs.radius}
            <NumberField min={0.1} step={0.5} className={`${inputClass} w-16`} value={radius} onCommit={(brushRadius) => useSceneUi.setState({ brushRadius: brushRadius ?? 1 })} />
          </label>
          {tool === 'brush' && (
            <label className="flex items-center gap-1 text-dim">
              {t.prefabs.spacing}
              <NumberField min={0.05} step={0.5} className={`${inputClass} w-16`} value={spacing} onCommit={(brushSpacing) => useSceneUi.setState({ brushSpacing: brushSpacing ?? 1 })} />
            </label>
          )}
        </>
      )}
      <button className={`${buttonClass} text-dim hover:bg-raised hover:text-text`} onClick={() => setTool(null)}>
        {t.prefabs.done}
      </button>
    </div>
  );
}

/** Rendered inside the viewport container; takes the pointer only while a tool is on. */
export function SceneToolOverlay() {
  const tool = useSceneUi((s) => s.tool);
  const [lasso, setLasso] = useState<Point2[]>([]);
  const [area, setArea] = useState<Point2[]>([]);
  const stroke = useRef<{ points: Point2[]; circles: Point2[]; last: Point2 | null } | null>(null);
  const layer = useRef<HTMLDivElement>(null);

  // Leaving the tool clears what it was drawing; Escape leaves it.
  useEffect(() => {
    setLasso([]);
    setArea([]);
    viewportTools()?.setAreaDraft([]);
    if (!tool) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTool(null);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [tool]);

  if (!tool) return null;

  const ground = (e: { clientX: number; clientY: number }, onObjects: boolean): Point2 | null => {
    const p = viewportTools()?.groundPoint(e.clientX, e.clientY, onObjects);
    return p ? [p[0], p[2]] : null;
  };

  const finishArea = () => {
    const { areaName, areaKind } = useSceneUi.getState();
    const name = areaName.trim() || getT().prefabs.areaDefaultName(Object.keys(selectDocState(useApp.getState()).areas ?? {}).length + 1);
    void dispatch('area.define', { name, kind: areaKind, polygon: area });
    setArea([]);
    viewportTools()?.setAreaDraft([]);
    useSceneUi.setState({ areaName: '' });
    setTool(null);
  };

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === 'area') {
      const p = ground(e, true);
      if (!p) return;
      const next = [...area, p];
      setArea(next);
      viewportTools()?.setAreaDraft([...next, next[0]]);
      return;
    }
    if (tool === 'lasso') {
      setLasso([[e.clientX, e.clientY]]);
      return;
    }
    stroke.current = { points: [], circles: [], last: null };
    move(e);
  };

  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (tool === 'lasso') {
      if (lasso.length > 0 && e.buttons === 1) setLasso((l) => [...l, [e.clientX, e.clientY]]);
      return;
    }
    const s = stroke.current;
    if (!s || (tool !== 'brush' && tool !== 'erase')) return;
    const p = ground(e, tool === 'brush');
    if (!p) return;
    const { brushRadius, brushSpacing } = useSceneUi.getState();
    if (s.last && Math.hypot(p[0] - s.last[0], p[1] - s.last[1]) < Math.max(brushSpacing, brushRadius * 0.5)) return;
    s.last = p;
    if (tool === 'brush') s.points.push(...dab(p, brushRadius, brushSpacing));
    else s.circles.push(p);
  };

  const up = () => {
    const set = activeInstanceSet();
    if (tool === 'lasso') {
      const points = lasso;
      setLasso([]);
      if (!set || points.length < 3) return;
      const polygon = points.map((p) => ground({ clientX: p[0], clientY: p[1] }, false)).filter((p): p is Point2 => p !== null);
      if (polygon.length >= 3) void dispatch('instances.select', { set, inside: { polygon } });
      return;
    }
    const s = stroke.current;
    stroke.current = null;
    if (!s || !set) return;
    const { brushRadius, brushSpacing, brushScale } = useSceneUi.getState();
    if (tool === 'brush' && s.points.length > 0) {
      void dispatch('instances.paint', { set, points: s.points, minDistance: brushSpacing, scale: brushScale, seed: Date.now() % 100000 });
    } else if (tool === 'erase' && s.circles.length > 0) {
      const obj = selectDocState(useApp.getState()).objects[set];
      const ids = new Set<string>();
      for (const center of s.circles) for (const id of selectInstances(obj, { circle: { center, radius: brushRadius } })) ids.add(id);
      if (ids.size > 0) dispatch('instances.remove', { set, ids: [...ids] }).catch(notifyError);
    }
  };

  const path = lasso.length > 1 && layer.current ? lassoPath(lasso, layer.current.getBoundingClientRect()) : null;

  return (
    <div
      ref={layer}
      className="absolute inset-0 z-[5]"
      style={{ cursor: tool === 'lasso' ? 'crosshair' : tool === 'area' ? 'copy' : 'cell' }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onDoubleClick={() => tool === 'area' && area.length >= 3 && finishArea()}
      onContextMenu={(e) => {
        // Right click: the last area point goes again.
        e.preventDefault();
        if (tool === 'area' && area.length > 0) {
          const next = area.slice(0, -1);
          setArea(next);
          viewportTools()?.setAreaDraft(next.length > 0 ? [...next, next[0]] : []);
        }
      }}
    >
      {path && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          <path d={path} fill="var(--highlight)" fillOpacity={0.12} stroke="var(--highlight)" strokeWidth={1.5} strokeDasharray="4 3" />
        </svg>
      )}
      {tool === 'area' ? (
        <AreaPanel
          points={area.length}
          onFinish={finishArea}
          onCancel={() => {
            setArea([]);
            setTool(null);
          }}
        />
      ) : (
        <BrushPanel />
      )}
    </div>
  );
}

function lassoPath(points: Point2[], rect: DOMRect): string {
  return `${points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x - rect.left},${y - rect.top}`).join(' ')} Z`;
}
