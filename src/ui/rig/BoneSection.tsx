// Properties panel of an armature: the mode (object, pose, bone editing) and the active bone: its name, parent, flags, and
// in pose mode its pose with a key button per channel, in bone editing its head, tail and roll.
import { DiamondPlus, Plus, X } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { frameOf, usePlayback } from '../../app/playback';
import { toggleAutoKey, toggleBonesInFront, useRigView } from '../../app/rigView';
import { selectDocState, useApp } from '../../app/store';
import { animatedState, boneTracksOf } from '../../core/animation';
import { hasKeyAt } from '../../core/playhead';
import { boneDescendants, headTailRoll, tidyVec } from '../../core/rig/model';
import { headEdit, poseSetParams, type PoseChannel } from '../../core/rig/poseEdit';
import { own } from '../../core/state';
import type { Armature, Bone, BonePose, DocState, Vec3 } from '../../core/types';
import { useT } from '../../i18n';
import { dispatch } from '../actions';
import { PickMenu, Segmented, Switch } from '../controls';
import { ScrubField } from '../ScrubField';
import { addBone, enterRig, exitRig } from './rigCommands';
import { restValues, rigSelection } from './rigLogic';

type Mode = 'object' | 'pose' | 'edit';

const axes = [
  { label: 'X', color: 'var(--axis-x)' },
  { label: 'Y', color: 'var(--axis-y)' },
  { label: 'Z', color: 'var(--axis-z)' },
] as const;

const channels: { key: PoseChannel; unit: string; step: number }[] = [
  { key: 'position', unit: 'm', step: 0.01 },
  { key: 'rotation', unit: '°', step: 0.5 },
  { key: 'scale', unit: '×', step: 0.01 },
];

const sectionTitle = 'mb-1.5 border-t border-line pt-3 text-[calc(12px*var(--font-scale))] font-semibold text-dim';

/** The name of the bone as a text field; the new name goes to armature.rename_bone. */
function BoneName({ armatureId, bone }: { armatureId: string; bone: Bone }) {
  const reverting = useRef(false);
  const t = useT().rig.properties;
  return (
    <input
      // Remount when the name changes from outside (undo, MCP), so the field never shows a stale value.
      key={`${bone.id}:${bone.name}`}
      aria-label={t.name}
      defaultValue={bone.name}
      spellCheck={false}
      className="h-7 w-full min-w-0 rounded-md bg-ink px-2 text-[calc(13px*var(--font-scale))] text-text ring-1 ring-line outline-none ring-inset hover:ring-line-strong focus:ring-accent"
      onBlur={(e) => {
        const next = e.currentTarget.value.trim();
        if (reverting.current || !next) e.currentTarget.value = bone.name;
        else if (next !== bone.name) void dispatch('armature.rename_bone', { armatureId, bone: bone.id, name: next });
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

/** The parent bone, the connection to it and whether the bone deforms. */
function BoneLinks({ armatureId, bones, bone }: { armatureId: string; bones: readonly Bone[]; bone: Bone }) {
  const t = useT().rig.properties;
  const below = useMemo(() => boneDescendants({ bones }, bone.id), [bones, bone.id]);
  const options = bones.filter((b) => b.id !== bone.id && !below.has(b.id)).map((b) => ({ value: b.id, title: b.name }));
  const update = (change: Record<string, unknown>) => void dispatch('armature.update_bones', { armatureId, items: [{ bone: bone.id, ...change }] });
  return (
    <div className="flex flex-col gap-2.5">
      <div>
        <div className="mb-1 text-[calc(12px*var(--font-scale))] text-dim">{t.parent}</div>
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <PickMenu label={t.parent} value={bone.parentId} options={options} placeholder={t.noParent} onChange={(value) => update({ parent: value })} />
          </div>
          {bone.parentId !== null && (
            <button
              type="button"
              aria-label={t.clearParent}
              title={t.clearParent}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-faint ring-1 ring-line ring-inset hover:bg-raised hover:text-text"
              onClick={() => update({ parent: null })}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.connected}</span>
        <Switch label={t.connected} checked={bone.connected === true} onChange={(next) => update({ connected: next })} />
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.deform}</span>
        <Switch label={t.deform} checked={bone.deform !== false} onChange={(next) => update({ deform: next })} />
      </div>
    </div>
  );
}

/** Pose mode: the pose of the bone as it is shown at the playhead, with a key button per channel. */
function PoseFields({ state, armatureId, bone }: { state: DocState; armatureId: string; bone: Bone }) {
  const t = useT();
  const docId = useApp((s) => s.activeDocId);
  const frame = usePlayback((s) => frameOf(docId, s));
  const autoKey = useRigView((s) => s.autoKey);
  const shown: BonePose | undefined = useMemo(() => (state.animation ? animatedState(state, frame) : state).objects[armatureId]?.armature?.pose?.[bone.id], [state, frame, armatureId, bone.id]);
  const tracks = boneTracksOf(state.animation, armatureId);
  const track = tracks ? own(tracks, bone.id) : undefined;
  const valueOf = (channel: PoseChannel): Vec3 => shown?.[channel] ?? [...restValues[channel]];
  return (
    <div className="flex flex-col gap-2.5">
      {channels.map(({ key, unit, step }) => {
        const value = valueOf(key);
        const keys = track?.[key];
        const keyed = keys !== undefined && hasKeyAt(keys, frame);
        const label = t.properties[key];
        return (
          <div key={key} role="group" aria-label={label}>
            <div className="mb-1 flex items-center gap-1.5 text-[calc(12px*var(--font-scale))]">
              <span className="text-dim">{label}</span>
              <span className="text-faint">{unit}</span>
              <button
                type="button"
                aria-label={t.rig.properties.keyChannel(label)}
                title={t.rig.properties.keyChannel(label)}
                className={`ml-auto flex size-5 items-center justify-center rounded hover:bg-raised ${keyed ? 'text-accent' : 'text-faint hover:text-text'}`}
                onClick={() => void dispatch('pose.set', { armatureId, frame, items: [{ bone: bone.id, [key]: value }] })}
              >
                <DiamondPlus size={13} strokeWidth={1.75} />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {axes.map((axis, i) => (
                <ScrubField
                  key={axis.label}
                  label={axis.label}
                  ariaLabel={`${label} ${axis.label}`}
                  color={axis.color}
                  value={value[i]}
                  step={step}
                  min={key === 'scale' ? 0 : undefined}
                  onCommit={(next) => {
                    const values = [...value] as Vec3;
                    values[i] = next;
                    void dispatch('pose.set', poseSetParams(state, armatureId, bone.id, key, values, frame, autoKey));
                  }}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Bone editing: head, tail and roll of the rest pose, in the armature's space. */
function RestFields({ armatureId, armature, bone }: { armatureId: string; armature: Armature; bone: Bone }) {
  const t = useT().rig.properties;
  const { head, tail, roll } = headTailRoll(bone);
  const update = (change: Record<string, unknown>) => void dispatch('armature.update_bones', { armatureId, items: [{ bone: bone.id, ...change }] });
  const vector = (label: string, value: Vec3, set: (next: Vec3) => void) => (
    <div role="group" aria-label={label}>
      <div className="mb-1 flex items-baseline gap-1.5 text-[calc(12px*var(--font-scale))]">
        <span className="text-dim">{label}</span>
        <span className="text-faint">m</span>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {axes.map((axis, i) => (
          <ScrubField
            key={axis.label}
            label={axis.label}
            ariaLabel={`${label} ${axis.label}`}
            color={axis.color}
            value={tidyVec(value)[i]}
            step={0.01}
            onCommit={(next) => {
              const values = [...value] as Vec3;
              values[i] = next;
              set(values);
            }}
          />
        ))}
      </div>
    </div>
  );
  return (
    <div className="flex flex-col gap-2.5">
      {/* Moving the head leaves the tail where it is, and the other way round. */}
      {vector(t.head, head, (next) => void dispatch('armature.update_bones', { armatureId, items: headEdit(armature, bone, next, tail) }))}
      {vector(t.tail, tail, (next) => update({ tail: next }))}
      <div className="grid grid-cols-3 gap-1">
        <ScrubField label="↻" ariaLabel={t.roll} color="var(--dim)" value={roll} step={0.5} onCommit={(next) => update({ roll: next })} />
      </div>
    </div>
  );
}

/** The mode switch, the display options and the active bone of the armature `id`. */
export function BoneSection({ id }: { id: string }) {
  // Only what the section reads, so that an unrelated change of the document does not redraw it.
  const parts = useApp(
    useShallow((s) => {
      const { objects, order, animation, clips, rig } = selectDocState(s);
      return { objects, order, animation, clips, rig };
    }),
  );
  // The fields the helpers read; kept as one object while they are unchanged.
  const state = useMemo(() => parts as unknown as DocState, [parts.objects, parts.order, parts.animation, parts.clips, parts.rig]); // eslint-disable-line react-hooks/exhaustive-deps
  const inFront = useRigView((s) => s.inFront);
  const autoKey = useRigView((s) => s.autoKey);
  const t = useT().rig.properties;
  const armature = state.objects[id]?.armature;
  if (!armature) return null;
  const rig = rigSelection(state);
  const here = rig?.armatureId === id ? rig : null;
  const mode: Mode = here?.mode ?? 'object';
  return (
    <div className="flex flex-col gap-2.5">
      <h3 className={sectionTitle}>{t.section}</h3>
      <Segmented<Mode>
        label={t.mode}
        value={mode}
        options={[
          { value: 'object', title: t.object },
          { value: 'pose', title: t.pose },
          { value: 'edit', title: t.edit },
        ]}
        onChange={(next) => void (next === 'object' ? exitRig() : enterRig(id, next))}
      />
      {here && (
        <>
          <div className="flex items-center justify-between">
            <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.inFront}</span>
            <Switch label={t.inFront} checked={inFront} onChange={toggleBonesInFront} />
          </div>
          {here.mode === 'pose' && (
            <div className="flex items-center justify-between">
              <span className="text-[calc(12.5px*var(--font-scale))] text-dim">{t.autoKey}</span>
              <Switch label={t.autoKey} checked={autoKey} onChange={toggleAutoKey} />
            </div>
          )}
          {here.mode === 'edit' && (
            <button
              type="button"
              className="flex h-7 items-center justify-center gap-1.5 rounded-md bg-ink text-[calc(12.5px*var(--font-scale))] text-text ring-1 ring-line ring-inset hover:bg-raised hover:ring-line-strong"
              onClick={() => void addBone()}
            >
              <Plus size={13} strokeWidth={2} />
              {t.addBone}
            </button>
          )}
          {here.active ? (
            <>
              <BoneName armatureId={id} bone={here.active} />
              {here.bones.length > 1 && <span className="text-[calc(12px*var(--font-scale))] text-faint">{t.activeOf(here.bones.length)}</span>}
              {here.mode === 'pose' ? <PoseFields state={state} armatureId={id} bone={here.active} /> : <RestFields armatureId={id} armature={armature} bone={here.active} />}
              <BoneLinks armatureId={id} bones={armature.bones} bone={here.active} />
            </>
          ) : (
            <p className="text-[calc(12.5px*var(--font-scale))] leading-relaxed text-faint">{armature.bones.length === 0 ? t.noBones : t.pickBone}</p>
          )}
        </>
      )}
    </div>
  );
}
