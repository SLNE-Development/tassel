// asset.*: the parametric model generators (core/studio/generators.ts).
import { z } from 'zod';
import { FREE_SCENE_FORMATS } from '../formats';
import { GENERATORS, generateAsset, generatorKinds } from '../studio/generators';
import type { Vec3 } from '../types';
import { addImported } from './importScene';
import { defineCommand, docState, updateDocState, vec3 } from './registry';

export const generatorCommands = [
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
