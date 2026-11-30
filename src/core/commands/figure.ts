// figure.*: characters with a skeleton, pose library, facial expressions, props and outfits (core/studio/figure.ts),
// and asset.*: the parametric model generators (core/studio/generators.ts).
import { z } from 'zod';
import { defaultAnimation, withKey, withTracks } from '../animation';
import { FREE_SCENE_FORMATS } from '../formats';
import { newId, own, uniqueName } from '../state';
import {
  blendPose,
  bodyPartMesh,
  EXPRESSIONS,
  figureBodyParts,
  figureTransforms,
  findPose,
  jointNames,
  OUTFITS,
  outfitSlots,
  POSES,
  PROP_SLOTS,
  propKinds,
  propParts,
  type Pose,
} from '../studio/figure';
import { GENERATORS, generateAsset, generatorKinds } from '../studio/generators';
import type { FigurePart, FigureRig } from '../studio/types';
import type { DocState, ImportedScene, Material, ObjectTrack, SceneObject, Transform, Vec3 } from '../types';
import { addImported } from './importScene';
import { defineCommand, docState, updateDocState, vec3 } from './registry';

const key = (name: string) => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[\s-]+/g, '_');

/** The figure by id or name; parts whose objects were deleted are left out. */
function figureOf(state: DocState, ref: string): FigureRig {
  const figures = state.figures ?? {};
  const figure = own(figures, ref) ?? Object.values(figures).find((f) => f.name === ref);
  if (!figure) {
    const names = Object.values(figures).map((f) => `${f.name} (${f.id})`);
    throw new Error(`No figure "${ref}" in this document. ${names.length > 0 ? `Figures: ${names.join(', ')}` : 'Create one with figure_create.'}`);
  }
  const parts = Object.fromEntries(Object.entries(figure.parts).filter(([, p]) => own(state.objects, p.objectId)));
  return { ...figure, parts };
}

function withFigure(state: DocState, figure: FigureRig): DocState {
  return { ...state, figures: { ...(state.figures ?? {}), [figure.id]: figure } };
}

/**
 * Puts the transforms of a figure's parts into the document: as the objects' own transforms, or with `frame`
 * as smooth position / rotation / scale keys at that frame (the animation is created or extended as needed).
 */
export function applyFigureTransforms(state: DocState, figure: FigureRig, transforms: Readonly<Record<string, Transform>>, frame?: number): DocState {
  const entries = Object.entries(figure.parts).filter(([name]) => transforms[name]);
  if (frame === undefined) {
    const objects = { ...state.objects };
    for (const [name, part] of entries) objects[part.objectId] = { ...objects[part.objectId], transform: transforms[name] };
    return { ...state, objects };
  }
  let animation = state.animation ?? defaultAnimation();
  if (frame >= animation.frameCount) animation = { ...animation, frameCount: frame + 1 };
  const tracks: [string, ObjectTrack][] = entries.map(([name, part]) => {
    const t = transforms[name];
    const track = animation.tracks[part.objectId] ?? {};
    return [
      part.objectId,
      {
        ...track,
        position: withKey(track.position, { frame, value: t.position, interpolation: 'smooth' }),
        rotation: withKey(track.rotation, { frame, value: t.rotation, interpolation: 'smooth' }),
        scale: withKey(track.scale, { frame, value: t.scale, interpolation: 'smooth' }),
      },
    ];
  });
  return { ...state, animation: withTracks(animation, tracks) };
}

function outfitMaterials(state: DocState, figure: Pick<FigureRig, 'name'>, outfit: string): { materials: Record<string, Material>; bySlot: Record<string, string> } {
  const colors = OUTFITS[outfit];
  if (!colors) throw new Error(`Unknown outfit "${outfit}". Outfits: ${Object.keys(OUTFITS).join(', ')}`);
  const materials = { ...state.materials };
  const bySlot: Record<string, string> = {};
  for (const slot of outfitSlots) {
    const name = `${figure.name} ${slot}`;
    const existing = Object.values(materials).find((m) => m.name === name);
    const material: Material = existing
      ? { ...existing, baseColor: colors[slot] }
      : { id: newId(), name, baseColor: colors[slot], metallic: 0, roughness: slot === 'eye' ? 0.3 : 0.8, emissive: '#000000', emissiveStrength: 0, normalScale: 1, maps: {} };
    materials[material.id] = material;
    bySlot[slot] = material.id;
  }
  return { materials, bySlot };
}

const poseParam = z.string().min(1).describe(`Pose from the library: ${Object.keys(POSES).join(', ')}.`);
const figureParam = z.string().min(1).describe('The figure: its id or name (figure_list).');
const frameParam = z.number().int().min(0).max(1_000_000).optional().describe('Write animation keys at this frame instead of changing the figure itself.');

export const figureCommands = [
  defineCommand({
    id: 'figure.create',
    title: 'Figur erstellen',
    description: `Create a character (Figur): ${Object.keys(figureBodyParts()).length} rigid low-poly body parts (head with eyes, brows, nose and mouth; torso, pelvis, arms, hands, legs, feet) as objects in a new group, moved by a joint hierarchy (${jointNames.join(', ')}). height in meters (default 1.8), position = point between the feet, heading = turn about Y in degrees (0 faces +Z). outfit: ${Object.keys(OUTFITS).join(', ')} (materials per slot). Then figure_set_pose, figure_set_expression, figure_attach_prop. Returns { id, name, groupId, parts: { name: objectId } }.`,
    params: z.object({
      name: z.string().min(1).default('Figur'),
      position: vec3.default([0, 0, 0]),
      heading: z.number().finite().default(0),
      height: z.number().positive().max(20).default(1.8),
      outfit: z.string().default('alltag'),
      pose: z.string().optional(),
      expression: z.string().default('neutral'),
    }),
    formats: FREE_SCENE_FORMATS,
    run(ctx, p) {
      const state = docState(ctx);
      const name = uniqueName(Object.values(state.figures ?? {}).map((f) => f.name), p.name);
      const expression = key(p.expression);
      if (!EXPRESSIONS[expression]) throw new Error(`Unknown expression "${p.expression}". Expressions: ${Object.keys(EXPRESSIONS).join(', ')}`);
      const pose = p.pose ? findPose(p.pose) : {};
      if (!pose) throw new Error(`Unknown pose "${p.pose}". Poses: ${Object.keys(POSES).join(', ')}`);
      const { materials, bySlot } = outfitMaterials(state, { name }, key(p.outfit));
      const parts = figureBodyParts();
      const partNames = Object.keys(parts);
      const scene: ImportedScene = {
        objects: partNames.map((part) => ({ name: `${name} ${part}`, mesh: bodyPartMesh(part), transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, smooth: false, material: null, group: 0 })),
        groups: [{ name, parent: null }],
        materials: [],
        textures: [],
        warnings: [],
      };
      const added = addImported({ ...state, materials }, scene, name);
      const groupId = added.result.groups[0].id;
      const rigParts: Record<string, FigurePart> = {};
      partNames.forEach((part, i) => {
        rigParts[part] = { ...parts[part], objectId: added.result.objects[i].id };
      });
      const figure: FigureRig = { id: newId(), name, groupId, origin: p.position, heading: p.heading, scale: p.height / 1.8, parts: rigParts, pose, expression, outfit: key(p.outfit), props: {} };
      let next = withFigure(added.state, figure);
      const objects = { ...next.objects };
      for (const part of Object.values(rigParts)) objects[part.objectId] = { ...objects[part.objectId], materialId: bySlot[part.slot] ?? null };
      next = applyFigureTransforms({ ...next, objects }, figure, figureTransforms(figure));
      updateDocState(ctx, () => next);
      return { id: figure.id, name, groupId, parts: Object.fromEntries(Object.entries(rigParts).map(([n, part]) => [n, part.objectId])) };
    },
  }),

  defineCommand({
    id: 'figure.list',
    title: 'Figuren auflisten',
    description: 'The figures of the document with their pose (joint angles), expression, outfit, props and group, plus the libraries: poses, expressions, outfits, props and prop slots.',
    params: z.object({}),
    formats: FREE_SCENE_FORMATS,
    run(ctx) {
      const state = docState(ctx);
      return {
        figures: Object.values(state.figures ?? {}).map((f) => ({ id: f.id, name: f.name, groupId: f.groupId, origin: f.origin, heading: f.heading, height: f.scale * 1.8, pose: f.pose, expression: f.expression, outfit: f.outfit, props: f.props })),
        poses: Object.keys(POSES),
        joints: jointNames,
        expressions: Object.keys(EXPRESSIONS),
        outfits: Object.keys(OUTFITS),
        props: propKinds,
        propSlots: Object.keys(PROP_SLOTS),
      };
    },
  }),

  defineCommand({
    id: 'figure.set_pose',
    title: 'Pose setzen',
    description: `Pose a figure: a pose from the library (${Object.keys(POSES).join(', ')}; "gehen" and "gehen2" are the two steps of a walk) and/or single joints ({ joint: [x, y, z] } Euler degrees in the parent's frame; -X swings arms and legs forward, +X bends knees, +Z lifts the left arm sideways, -Z the right). blend (0..1, default 1) mixes from the current pose towards the new one. With at (a frame) the pose is written as smooth position / rotation / scale keys of every body part at that frame (the animation grows if needed), so poses at several frames make a motion; without it the figure itself changes. origin / heading move the whole figure. Returns { pose, frame? }.`,
    params: z.object({
      figure: figureParam,
      pose: poseParam.optional(),
      joints: z.record(z.string(), vec3).optional(),
      blend: z.number().min(0).max(1).default(1),
      at: frameParam,
      origin: vec3.optional(),
      heading: z.number().finite().optional(),
    }),
    formats: FREE_SCENE_FORMATS,
    run(ctx, p) {
      const state = docState(ctx);
      const figure = figureOf(state, p.figure);
      let target: Pose = { ...figure.pose };
      if (p.pose) {
        const pose = findPose(p.pose);
        if (!pose) throw new Error(`Unknown pose "${p.pose}". Poses: ${Object.keys(POSES).join(', ')}`);
        target = { ...pose };
      }
      for (const [joint, angles] of Object.entries(p.joints ?? {})) {
        if (!jointNames.includes(joint)) throw new Error(`Unknown joint "${joint}". Joints: ${jointNames.join(', ')}`);
        target = { ...target, [joint]: angles };
      }
      const pose = blendPose(figure.pose, target, p.blend);
      const moved: FigureRig = { ...figure, pose, ...(p.origin ? { origin: p.origin } : {}), ...(p.heading !== undefined ? { heading: p.heading } : {}) };
      updateDocState(ctx, (s) => applyFigureTransforms(withFigure(s, moved), moved, figureTransforms(moved), p.at));
      return { pose, ...(p.at !== undefined ? { frame: p.at } : {}) };
    },
  }),

  defineCommand({
    id: 'figure.set_expression',
    title: 'Gesichtsausdruck setzen',
    description: `Set the facial expression of a figure (${Object.keys(EXPRESSIONS).join(', ')}): mouth, eyes and brows are moved, turned and scaled. With at (a frame) it is written as keys at that frame. Returns { expression }.`,
    params: z.object({ figure: figureParam, expression: z.string().min(1), at: frameParam }),
    formats: FREE_SCENE_FORMATS,
    run(ctx, p) {
      const figure = figureOf(docState(ctx), p.figure);
      const expression = key(p.expression);
      if (!EXPRESSIONS[expression]) throw new Error(`Unknown expression "${p.expression}". Expressions: ${Object.keys(EXPRESSIONS).join(', ')}`);
      const next = { ...figure, expression };
      const face = Object.fromEntries(Object.entries(figureTransforms(next)).filter(([name]) => ['eye_l', 'eye_r', 'brow_l', 'brow_r', 'mouth'].includes(name)));
      updateDocState(ctx, (s) => applyFigureTransforms(withFigure(s, next), next, face, p.at));
      return { expression };
    },
  }),

  defineCommand({
    id: 'figure.attach_prop',
    title: 'Requisite anhängen',
    description: `Put a prop into a slot of a figure (${Object.keys(PROP_SLOTS).join(', ')}; default hand_r): ${propKinds.join(', ')} - simple generated objects that move with the hand from then on (also in poses and keys). prop null removes what is in the slot. Returns { slot, prop, objects }.`,
    params: z.object({ figure: figureParam, prop: z.string().min(1).nullable(), slot: z.string().default('hand_r') }),
    formats: FREE_SCENE_FORMATS,
    run(ctx, p) {
      const state = docState(ctx);
      const figure = figureOf(state, p.figure);
      if (!PROP_SLOTS[p.slot]) throw new Error(`Unknown prop slot "${p.slot}". Slots: ${Object.keys(PROP_SLOTS).join(', ')}`);
      // Whatever was in the slot goes.
      const prefix = `prop:${p.slot}:`;
      const oldIds = new Set(Object.entries(figure.parts).filter(([n]) => n.startsWith(prefix)).map(([, part]) => part.objectId));
      const parts = Object.fromEntries(Object.entries(figure.parts).filter(([n]) => !n.startsWith(prefix)));
      let next: DocState = { ...state, objects: Object.fromEntries(Object.entries(state.objects).filter(([id]) => !oldIds.has(id))), order: state.order.filter((id) => !oldIds.has(id)) };
      const props = { ...figure.props };
      delete props[p.slot];
      let objects: { name: string; id: string }[] = [];
      if (p.prop !== null) {
        const kind = key(p.prop);
        const made = propParts(kind, p.slot);
        const scene: ImportedScene = {
          objects: made.map((m, i) => ({ name: `${figure.name} ${kind} ${i + 1}`, mesh: m.mesh, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, smooth: false, material: i, group: null })),
          groups: [],
          materials: made.map((m, i) => ({ name: `${kind} ${i + 1}`, baseColor: m.color, metallic: 0, roughness: 0.6, emissive: '#000000', emissiveStrength: 0, normalScale: 1, maps: {} })),
          textures: [],
          warnings: [],
        };
        const added = addImported(next, scene, kind, { groupId: own(next.groups, figure.groupId) ? figure.groupId : null });
        next = added.state;
        made.forEach((m, i) => {
          parts[m.name] = { ...m.part, objectId: added.result.objects[i].id };
        });
        props[p.slot] = kind;
        objects = added.result.objects;
      }
      const rig: FigureRig = { ...figure, parts, props };
      next = applyFigureTransforms(withFigure(next, rig), rig, figureTransforms(rig));
      updateDocState(ctx, () => next);
      return { slot: p.slot, prop: p.prop === null ? null : key(p.prop), objects };
    },
  }),

  defineCommand({
    id: 'figure.set_outfit',
    title: 'Outfit wechseln',
    description: `Dress a figure in another outfit (${Object.keys(OUTFITS).join(', ')}): the colours of its materials per slot (skin, hair, shirt, pants, shoes, eye, mouth). Returns { outfit }.`,
    params: z.object({ figure: figureParam, outfit: z.string().min(1) }),
    formats: FREE_SCENE_FORMATS,
    run(ctx, p) {
      const state = docState(ctx);
      const figure = figureOf(state, p.figure);
      const outfit = key(p.outfit);
      const { materials, bySlot } = outfitMaterials(state, figure, outfit);
      const objects: Record<string, SceneObject> = { ...state.objects };
      for (const part of Object.values(figure.parts)) if (bySlot[part.slot]) objects[part.objectId] = { ...objects[part.objectId], materialId: bySlot[part.slot] };
      updateDocState(ctx, (s) => withFigure({ ...s, materials, objects }, { ...figure, outfit }));
      return { outfit };
    },
  }),

  // ---- asset generator ------------------------------------------------------------------------------
  defineCommand({
    id: 'asset.list_generators',
    title: 'Generatoren auflisten',
    description: 'The parametric model generators of asset_generate with their parameters (key, label, min, max, step, default) and colours.',
    params: z.object({}),
    formats: FREE_SCENE_FORMATS,
    run: () => ({ generators: generatorKinds.map((kind) => ({ kind, ...GENERATORS[kind] })) }),
  }),

  defineCommand({
    id: 'asset.generate',
    title: 'Asset generieren',
    description: `Generate a parametric low-poly model as ONE group of plain objects with materials: kind ${generatorKinds.join(', ')}. params: numbers by key (clamped to the slider ranges; see asset_list_generators), colours as #rrggbb (wall, roof, trim / body, glass, tire). The model stands on the ground with its origin at the centre of its footprint; position / rotation (Y turn in degrees) place it. Returns { groupId, objects, bounds }.`,
    params: z.object({
      kind: z.enum(generatorKinds),
      params: z.record(z.string(), z.union([z.number(), z.string()])).default({}),
      position: vec3.default([0, 0, 0]),
      rotation: z.number().finite().default(0),
      name: z.string().min(1).optional(),
    }),
    formats: FREE_SCENE_FORMATS,
    run(ctx, p) {
      const scene = generateAsset(p.kind, p.params);
      if (p.name) scene.groups[0] = { ...scene.groups[0], name: p.name };
      const added = addImported(docState(ctx), scene, GENERATORS[p.kind].title, { position: p.position as Vec3, rotation: [0, p.rotation, 0] });
      updateDocState(ctx, () => added.state);
      return { kind: p.kind, groupId: added.result.groups[0]?.id, objects: added.result.objects.length, bounds: added.result.bounds };
    },
  }),
];
