import { Euler, Matrix3, Matrix4, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { applyFrame, tbnView, threeTbnView, type FrameInput, type Vec3 } from './tangentSpace';

const rotation = (x: number, y: number, z: number) => new Matrix4().makeRotationFromEuler(new Euler((x * Math.PI) / 180, (y * Math.PI) / 180, (z * Math.PI) / 180));
const scaling = (x: number, y: number, z: number) => new Matrix4().makeScale(x, y, z);
const place = (...matrices: Matrix4[]) => matrices.reduce((all, m) => all.multiply(m), new Matrix4());

// A point of a quad facing +z with Tessel's v-up UVs: T = +x (+u), B = +y (+v), w = +1, the normal +z.
const LOCAL = { tangent: [1, 0, 0, 1], normal: [0, 0, 1] } as const;
// A view looking at the scene from an angle, so that the check is not an identity in disguise.
const VIEW = place(rotation(20, -35, 10), new Matrix4().makeTranslation(0.3, -0.2, -4));

// The four bevel faces of the test normal map in tangent space: tilted 30 degrees to -u, +u, +v and -v.
const tilt = (x: number, y: number): Vec3 => {
  const s = Math.sin(Math.PI / 6);
  return [x * s, y * s, Math.cos(Math.PI / 6)];
};
const BEVELS: Vec3[] = [tilt(-1, 0), tilt(1, 0), tilt(0, 1), tilt(0, -1)];

/**
 * What the shading must show: the normal the map describes on the flat quad, `T m.x + B m.y + N m.z` in local space (T, B, N
 * orthonormal there, B = +v), taken to view space like a surface normal, by the inverse transpose of the matrices.
 */
function expected(m: Vec3, model: Matrix4, instance?: Matrix4): Vec3 {
  const local = new Vector3(m[0], m[1], m[2]);
  const normal = (matrix: Matrix4) => new Matrix3().getNormalMatrix(matrix);
  if (instance) local.applyMatrix3(normal(instance)).normalize();
  local.applyMatrix3(normal(place(VIEW, model))).normalize();
  return [local.x, local.y, local.z];
}

const input = (model: Matrix4, instance?: Matrix4, backFacing = false): FrameInput => ({
  ...LOCAL,
  tangent: [...LOCAL.tangent],
  normal: [...LOCAL.normal],
  modelView: place(VIEW, model).elements,
  instance: instance?.elements,
  backFacing,
});

const close = (a: Vec3, b: Vec3, digits = 6) => {
  for (let i = 0; i < 3; i++) expect(a[i]).toBeCloseTo(b[i], digits);
};
const agrees = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-4;

interface Scene {
  name: string;
  model: Matrix4;
  instance?: Matrix4;
  /** Whether three's own frame is right here (it is, as long as no instance turns and nothing is mirrored). */
  threeIsRight: boolean;
}

const scenes: Scene[] = [
  { name: 'an object as it is', model: new Matrix4(), threeIsRight: true },
  { name: 'a rotated and uniformly scaled object', model: place(rotation(40, 25, -70), scaling(2, 2, 2)), threeIsRight: true },
  { name: 'an instance turned 90 degrees about the normal', model: new Matrix4(), instance: rotation(0, 0, 90), threeIsRight: true },
  { name: 'an instance turned about three axes (35, 20, 60 degrees)', model: new Matrix4(), instance: rotation(35, 20, 60), threeIsRight: true },
  { name: 'a turned instance of a turned object', model: rotation(10, -50, 30), instance: place(rotation(35, 20, 60), scaling(0.5, 0.5, 0.5)), threeIsRight: true },
  { name: 'an object with scale -1 on x', model: scaling(-1, 1, 1), threeIsRight: false },
  { name: 'an object mirrored on z and rotated', model: place(rotation(0, 30, 0), scaling(1, 1, -1)), threeIsRight: false },
  { name: 'a mirrored instance (scale -1 on x)', model: new Matrix4(), instance: scaling(-1, 1, 1), threeIsRight: false },
  { name: 'a mirrored instance in a mirrored object (the mirrors cancel: three is right)', model: scaling(-1, 1, 1), instance: scaling(-1, 1, 1), threeIsRight: true },
  { name: 'a turned, mirrored instance', model: rotation(15, 15, 15), instance: place(rotation(0, 0, 90), scaling(1, -1, 1)), threeIsRight: false },
];

describe('the tangent frame node (CPU twin)', () => {
  for (const { name, model, instance, threeIsRight } of scenes) {
    it(`${name}: every bevel face gets the normal the map describes`, () => {
      const frame = tbnView(input(model, instance));
      for (const m of BEVELS) close(applyFrame(frame, m), expected(m, model, instance));
    });

    it(`${name}: three's own frame ${threeIsRight ? 'agrees' : 'is wrong'}`, () => {
      const frame = threeTbnView(input(model, instance));
      const wrong = BEVELS.filter((m) => !agrees(applyFrame(frame, m), expected(m, model, instance)));
      if (threeIsRight) expect(wrong).toHaveLength(0);
      else expect(wrong.length).toBeGreaterThan(0);
    });
  }

  it('is an orthonormal frame with B = +v of the surface, T = +u, N = the surface normal', () => {
    for (const { model, instance } of scenes) {
      const { T, B, N } = tbnView(input(model, instance));
      const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      expect(dot(T, N)).toBeCloseTo(0, 6);
      expect(dot(B, N)).toBeCloseTo(0, 6);
      expect(dot(T, B)).toBeCloseTo(0, 6);
      // Where +u and +v of the quad go in view space: the vectors as the matrices move them (v is a direction on the surface).
      const direction = (v: Vec3) => {
        const x = new Vector3(...v);
        if (instance) x.transformDirection(instance);
        return x.transformDirection(place(VIEW, model)).toArray() as Vec3;
      };
      close(T, direction([1, 0, 0]));
      close(B, direction([0, 1, 0]));
    }
  });

  it('turns the whole frame on the back of a face, so the shaded normal is the mirror image', () => {
    for (const { model, instance } of scenes) {
      const front = tbnView(input(model, instance));
      const back = tbnView(input(model, instance, true));
      for (const m of BEVELS) {
        const [f, b] = [applyFrame(front, m), applyFrame(back, m)];
        close(b, [-f[0], -f[1], -f[2]]);
      }
    }
  });

  it('leaves the normal alone where the tangent lies along it (the node\'s guard), instead of a NaN frame', () => {
    for (const { model, instance } of scenes) {
      // A tangent along the normal: what a collapsed UV triangle on a face facing +z could have given.
      const frame = tbnView({ ...input(model, instance), tangent: [0, 0, 1, -1] });
      for (const m of BEVELS) {
        const shaded = applyFrame(frame, m);
        expect(shaded.every(Number.isFinite)).toBe(true);
        close(shaded, tbnView(input(model, instance)).N);
      }
    }
  });

  it('with the sign of a mirrored UV mapping (T = -x, w = -1) a bevel to +u still tilts towards the picture\'s +u', () => {
    // The same quad with u mirrored: the tangent is -x and w is -1; +u points to -x on the surface, +v stays +y.
    const mirroredUvs = { tangent: [-1, 0, 0, -1] as [number, number, number, number], normal: [0, 0, 1] as Vec3 };
    const frame = tbnView({ ...input(new Matrix4()), ...mirroredUvs });
    const toU = applyFrame(frame, tilt(1, 0));
    // In view space the surface's -x axis, tilted out of the plane.
    const surfaceMinusX = new Vector3(-1, 0, 0).transformDirection(VIEW).toArray() as Vec3;
    expect(toU[0] * surfaceMinusX[0] + toU[1] * surfaceMinusX[1] + toU[2] * surfaceMinusX[2]).toBeGreaterThan(0.45);
  });
});
