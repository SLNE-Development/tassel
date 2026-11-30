// The figure panel (pose editor): pick a figure, apply poses from the palette, turn single joints with
// sliders, set the expression, props and outfit; optionally as keys at the timeline's current frame.
import { Plus, UserRound } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../../app/store';
import { frameOf, usePlayback } from '../../app/playback';
import { EXPRESSIONS, jointNames, OUTFITS, POSES, PROP_SLOTS, propKinds } from '../../core/studio/figure';
import type { Vec3 } from '../../core/types';
import { useT } from '../../i18n';
import { PickMenu, Switch } from '../controls';
import { FieldRow, SectionTitle, smallButton, Vec3Row } from './fields';
import { run } from './studioUi';

export function FigurePanel() {
  const tt = useT();
  const t = tt.studio.figure;
  const docId = useApp((s) => s.activeDocId);
  const figures = useApp((s) => s.docs[s.activeDocId]?.state.figures);
  const list = Object.values(figures ?? {});
  const [chosen, setChosen] = useState<string | null>(null);
  const [joint, setJoint] = useState('shoulder_r');
  const [asKey, setAsKey] = useState(false);
  const [slot, setSlot] = useState('hand_r');
  const frame = usePlayback((s) => frameOf(docId, s));
  const figure = list.find((f) => f.id === chosen) ?? list[0] ?? null;
  const at = asKey ? { at: frame } : {};

  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <UserRound size={14} className="text-dim" />
        <h2 className="flex-1 truncate text-[calc(12.5px*var(--font-scale))] font-semibold text-text">{t.title}</h2>
        <button className={smallButton} onClick={async () => { const out = await run<{ id: string }>('figure.create', { name: tt.studio.figure.figure }); if (out) setChosen(out.id); }}>
          <Plus size={13} /> {t.create}
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {!figure ? (
          <p className="text-[calc(12px*var(--font-scale))] text-faint">{t.none}</p>
        ) : (
          <>
            <FieldRow title={t.figure}>
              <PickMenu label={t.figure} value={figure.id} placeholder={figure.name} options={list.map((f) => ({ value: f.id, title: f.name }))} onChange={setChosen} />
            </FieldRow>
            <FieldRow title={t.asKey}>
              <div className="flex items-center gap-2">
                <Switch label={t.asKey} checked={asKey} onChange={setAsKey} />
                {asKey && <span className="tnum text-[calc(11.5px*var(--font-scale))] text-faint">#{frame}</span>}
              </div>
            </FieldRow>
            <SectionTitle>{t.poses}</SectionTitle>
            <div className="grid grid-cols-2 gap-1">
              {Object.keys(POSES).map((pose) => (
                <button key={pose} className={smallButton} onClick={() => run('figure.set_pose', { figure: figure.id, pose, ...at })}>
                  {t.poseNames[pose] ?? pose}
                </button>
              ))}
            </div>
            <SectionTitle>{t.joints}</SectionTitle>
            <FieldRow title={t.joint}>
              <PickMenu label={t.joint} value={joint} placeholder={joint} options={jointNames.map((j) => ({ value: j, title: j }))} onChange={setJoint} />
            </FieldRow>
            <Vec3Row
              label={joint}
              step={1}
              value={(figure.pose[joint] ?? [0, 0, 0]) as Vec3}
              onCommit={(angles) => run('figure.set_pose', { figure: figure.id, joints: { [joint]: angles }, ...at })}
            />
            <SectionTitle>{t.expression}</SectionTitle>
            <div className="grid grid-cols-3 gap-1">
              {Object.keys(EXPRESSIONS).map((expression) => (
                <button key={expression} className={`${smallButton} ${figure.expression === expression ? 'border-accent text-accent' : ''}`} onClick={() => run('figure.set_expression', { figure: figure.id, expression, ...at })}>
                  {t.expressionNames[expression] ?? expression}
                </button>
              ))}
            </div>
            <SectionTitle>{t.prop}</SectionTitle>
            <FieldRow title={t.slot}>
              <PickMenu label={t.slot} value={slot} placeholder={slot} options={Object.keys(PROP_SLOTS).map((s) => ({ value: s, title: t.slots[s] ?? s }))} onChange={setSlot} />
            </FieldRow>
            <div className="grid grid-cols-3 gap-1">
              <button className={`${smallButton} ${!figure.props[slot] ? 'border-accent text-accent' : ''}`} onClick={() => run('figure.attach_prop', { figure: figure.id, prop: null, slot })}>
                {t.empty}
              </button>
              {propKinds.map((prop) => (
                <button key={prop} className={`${smallButton} ${figure.props[slot] === prop ? 'border-accent text-accent' : ''}`} onClick={() => run('figure.attach_prop', { figure: figure.id, prop, slot })}>
                  {t.propNames[prop] ?? prop}
                </button>
              ))}
            </div>
            <SectionTitle>{t.outfit}</SectionTitle>
            <div className="grid grid-cols-3 gap-1">
              {Object.keys(OUTFITS).map((outfit) => (
                <button key={outfit} className={`${smallButton} ${figure.outfit === outfit ? 'border-accent text-accent' : ''}`} onClick={() => run('figure.set_outfit', { figure: figure.id, outfit })}>
                  {t.outfitNames[outfit] ?? outfit}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
