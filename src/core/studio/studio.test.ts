import { describe, expect, it } from 'vitest';
import { testApp } from '../minecraft/testing';
import { parseProject, serializeProject } from '../project';
import { activeDoc } from '../state';
import { blendPose, figureTransforms, JOINTS, POSES } from './figure';
import { gableRoof, generateAsset, generatorKinds, GENERATORS, generatorValues } from './generators';

describe('figures', () => {
  const rig = (pose = {}) => ({
    id: 'f',
    name: 'Detlef',
    groupId: 'g',
    origin: [0, 0, 0] as [number, number, number],
    heading: 0,
    scale: 1,
    parts: { hand_l: { objectId: 'h', joint: 'hand_l', center: [0.2, 0.83, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number], slot: 'skin' } },
    pose,
    expression: 'neutral',
    outfit: 'alltag',
    props: {},
  });

  it('moves rigid parts along the joint chain', () => {
    expect(figureTransforms(rig()).hand_l.position).toEqual([0.2, 0.83, 0]);
    // The left arm lifted sideways by 90°: the hand points out along +X at shoulder height.
    const lifted = figureTransforms(rig({ shoulder_l: [0, 0, 90] })).hand_l;
    expect(lifted.position[0]).toBeCloseTo(0.2 + (1.42 - 0.83));
    expect(lifted.position[1]).toBeCloseTo(1.42);
    expect(lifted.rotation).toEqual([0, 0, 90]);
    // Turned and moved as a whole.
    const turned = figureTransforms({ ...rig(), origin: [5, 0, 0], heading: 180 }).hand_l.position;
    expect(turned[0]).toBeCloseTo(4.8);
  });

  it('blends poses joint by joint and has a pose library on known joints', () => {
    expect(blendPose({ hip_l: [-20, 0, 0] }, { knee_l: [40, 0, 0] }, 0.5)).toEqual({ hip_l: [-10, 0, 0], knee_l: [20, 0, 0] });
    for (const pose of Object.values(POSES)) for (const joint of Object.keys(pose)) expect(JOINTS[joint]).toBeDefined();
  });

  it('figure_create builds the parts and figure_set_pose writes keys of every part', async () => {
    const t = testApp();
    const created = await t.run('figure.create', { name: 'Detlef', position: [2, 0, 0], outfit: 'post' });
    expect(Object.keys(created.parts)).toHaveLength(22);
    const state = t.state();
    expect(state.groups[created.groupId].name).toBe('Detlef');
    expect(state.objects[created.parts.head].transform.position).toEqual([2, 1.64, 0]);
    expect(Object.values(state.materials).find((m) => m.name === 'Detlef shirt')?.baseColor).toBe('#f2c500');

    await t.run('figure.set_pose', { figure: 'Detlef', pose: 'jubeln', at: 0 });
    await t.run('figure.set_pose', { figure: 'Detlef', pose: 'winken', at: 30, blend: 0.5 });
    const animation = t.state().animation!;
    const track = animation.tracks[created.parts.hand_r];
    expect(track.position!.map((k) => k.frame)).toEqual([0, 30]);
    expect(track.rotation![1].interpolation).toBe('smooth');
    expect(animation.frameCount).toBeGreaterThanOrEqual(31);
    // Joint angles of a half blend.
    expect(t.state().figures![created.id].pose.shoulder_r).toEqual([0, 0, -127.5]);

    await t.run('figure.attach_prop', { figure: 'Detlef', prop: 'Kettensäge' });
    expect(Object.keys(t.state().figures![created.id].parts).filter((n) => n.startsWith('prop:hand_r'))).toHaveLength(2);
    await t.run('figure.attach_prop', { figure: 'Detlef', prop: 'tasse' });
    expect(Object.values(t.state().objects).filter((o) => o.name.includes('kettensaege'))).toHaveLength(0);
    await t.run('figure.set_expression', { figure: 'Detlef', expression: 'überrascht' });
    expect(t.state().objects[created.parts.mouth].transform.scale[1]).toBeCloseTo(2.6);
    await expect(t.run('figure.set_pose', { figure: 'Detlef', pose: 'tanzen' })).rejects.toThrow(/Unknown pose/);
  });

  it('saves figures with the document and drops parts whose object is not in the file', async () => {
    const t = testApp();
    const created = await t.run('figure.create', { name: 'Detlef' });
    const saved = serializeProject(activeDoc(t.app()));
    expect(parseProject(saved).state.figures).toEqual(t.state().figures);

    const file = JSON.parse(saved);
    file.objects = file.objects.filter((o: { id: string }) => o.id !== created.parts.head);
    expect(Object.keys(parseProject(JSON.stringify(file)).state.figures![created.id].parts)).toHaveLength(21);
    file.objects = [];
    expect(parseProject(JSON.stringify(file)).state.figures).toBeUndefined();
    file.figures = [{ id: 'f' }];
    expect(() => parseProject(JSON.stringify(file))).toThrow(/Not a valid Tessel file: 0\.name/);
  });
});

describe('asset generator', () => {
  it('clamps parameters and refuses unknown ones', () => {
    expect(generatorValues('einfamilienhaus', { floors: 9, width: 3 }).values).toMatchObject({ floors: 3, width: 4 });
    expect(() => generatorValues('auto', { wings: 2 })).toThrow(/no parameter "wings"/);
    expect(() => generatorValues('auto', { body: 'red' })).toThrow(/#rrggbb/);
  });

  it('builds closed, outward-facing roof prisms', () => {
    const roof = gableRoof(8, 10, 45, 0);
    expect(roof.faces).toHaveLength(5);
    // The ridge is half the width high at 45°.
    expect(Math.max(...roof.positions.filter((_, i) => i % 3 === 1))).toBeCloseTo(4);
  });

  it('generates every kind as one group of objects with materials', () => {
    for (const kind of generatorKinds) {
      const scene = generateAsset(kind);
      expect(scene.groups).toHaveLength(1);
      expect(scene.objects.length).toBeGreaterThan(3);
      expect(scene.materials.length).toBe(GENERATORS[kind].colors.length);
      for (const object of scene.objects) expect(object.mesh.faces.length).toBeGreaterThan(0);
    }
    // More floors, more windows.
    const one = generateAsset('mehrfamilienhaus', { floors: 2 }).objects.length;
    const five = generateAsset('mehrfamilienhaus', { floors: 5 }).objects.length;
    expect(five).toBeGreaterThan(one);
  });

  it('asset_generate adds the model as a group at the position', async () => {
    const t = testApp();
    const out = await t.run('asset.generate', { kind: 'kirche', params: { towerHeight: 30 }, position: [10, 0, 0], name: 'St. Paragraf' });
    expect(t.state().groups[out.groupId].name).toBe('St. Paragraf');
    expect(out.bounds.max[1]).toBeGreaterThanOrEqual(30);
    expect(out.bounds.min[0]).toBeGreaterThan(0);
  });
});
