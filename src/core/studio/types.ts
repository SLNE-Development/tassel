// The figure rigs (8.4) that live in scene documents. DOM-free and immutable.
import type { Vec3 } from '../types';

/** One rigid part of a figure: a scene object that moves with a joint. */
export interface FigurePart {
  readonly objectId: string;
  readonly joint: string;
  /** Centre of the part in the figure's rest space (meters for a 1.8 m figure, origin between the feet). */
  readonly center: Vec3;
  /** Rest rotation of the part (Euler XYZ degrees). */
  readonly rotation: Vec3;
  /** Rest scale of the part's mesh. */
  readonly scale: Vec3;
  /** Material slot of the outfit (skin, hair, shirt, pants, shoes, eye, mouth) or 'prop'. */
  readonly slot: string;
}

/** A character: a joint hierarchy that moves rigid body parts (objects of the document). */
export interface FigureRig {
  readonly id: string;
  readonly name: string;
  readonly groupId: string;
  /** World position of the figure's origin (between the feet) and its heading about Y in degrees. */
  readonly origin: Vec3;
  readonly heading: number;
  /** 1 = 1.8 m tall. */
  readonly scale: number;
  readonly parts: Readonly<Record<string, FigurePart>>;
  /** Joint rotations (Euler XYZ degrees) of the current pose; missing joints are at rest. */
  readonly pose: Readonly<Record<string, Vec3>>;
  readonly expression: string;
  readonly outfit: string;
  /** Prop kind per slot (e.g. hand_r: 'tasse'); its parts are in `parts` as `prop:<slot>:<n>`. */
  readonly props: Readonly<Record<string, string>>;
}
