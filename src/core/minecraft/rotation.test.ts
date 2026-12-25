import { Euler, MathUtils, Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';
import { importBbmodel } from '../bbmodel';
import type { Vec3 } from '../types';
import { exportJavaModel } from './javaExport';
import { importJavaModel } from './javaImport';

/** Rotation matrix from three.js, as an independent reference. */
const matrix = (deg: readonly number[], order: 'XYZ' | 'ZYX') =>
  new Matrix4().makeRotationFromEuler(new Euler(...(deg.map(MathUtils.degToRad) as Vec3), order)).elements;
const sameMatrix = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5));

const model = (rotation: Vec3) =>
  JSON.stringify({ elements: [{ from: [0, 0, 0], to: [4, 4, 4], rotation: { x: rotation[0], y: rotation[1], z: rotation[2], origin: [8, 8, 8] }, faces: { up: {} } }] });
const imported = (rotation: Vec3) => {
  const { state } = importJavaModel(model(rotation));
  return { state, tessel: state.objects[state.order[0]].transform.rotation };
};
const written = (state: Parameters<typeof exportJavaModel>[0]) => {
  const r = JSON.parse(exportJavaModel(state)).elements[0].rotation ?? { x: 0, y: 0, z: 0 };
  return [r.x, r.y, r.z] as Vec3;
};

const angles = [-170, -90, -45, -10, 0, 22.5, 30, 89.9, 90, 135, 180];
const sweep = angles.flatMap((x) => angles.flatMap((y) => angles.map((z): Vec3 => [x, y, z])));

describe('element rotation order (Minecraft: Rz * Ry * Rx, Tessel: Rx * Ry * Rz)', () => {
  it('keeps the orientation on import and on export', () => {
    for (const rotation of sweep) {
      const { state, tessel } = imported(rotation);
      sameMatrix(matrix(tessel, 'XYZ'), matrix(rotation, 'ZYX'));
      sameMatrix(matrix(written(state), 'ZYX'), matrix(rotation, 'ZYX'));
    }
  });

  it('gives the original angles back where they are unambiguous', () => {
    for (const rotation of [[30, 45, 10], [45, 45, 0], [-170, 22.5, 135], [12.3456, -67.8901, 0.0001], [1, 89.9, 1], [180, 30, 10]] as Vec3[]) {
      const back = written(imported(rotation).state);
      back.forEach((v, i) => expect((v - rotation[i]) % 360).toBeCloseTo(0, 9));
    }
  });

  it('passes rotations about one axis through unchanged', () => {
    for (const rotation of [[0, 135, 0], [-160, 0, 0], [0, 0, 180], [0, 90, 0]] as Vec3[]) {
      const { state, tessel } = imported(rotation);
      expect(tessel).toEqual(rotation);
      expect(written(state)).toEqual(rotation);
    }
  });

  it('writes a Blockbench rotation of a .bbmodel back as it was', () => {
    const { state } = importBbmodel(
      JSON.stringify({
        meta: { format_version: '4.10', model_format: 'java_block' },
        elements: [{ uuid: 'a', from: [0, 0, 0], to: [4, 4, 4], origin: [8, 8, 8], rotation: [30, 45, 10], faces: { up: { uv: [0, 0, 4, 4] } } }],
        outliner: ['a'],
      }),
    );
    sameMatrix(matrix(state.objects[state.order[0]].transform.rotation, 'XYZ'), matrix([30, 45, 10], 'ZYX'));
    expect(written(state)).toEqual([30, 45, 10]);
  });
});
