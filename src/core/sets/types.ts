// Data model of sets (sub-scenes in their own files), maps (geo sets), zoom chains and particle systems.
// DOM-free and immutable like the rest of core. The fields that hang on `DocState` / `SceneObject` are
// all optional, so files written before sets existed load unchanged.
import type { KeyInterpolation, Vec3 } from '../types';

/** A value of a set parameter: scalars and lists of strings (e.g. region names). */
export type SetParamValue = string | number | boolean | readonly string[];

export const setParamTypes = ['string', 'number', 'boolean', 'list'] as const;
export type SetParamType = (typeof setParamTypes)[number];

/** A parameter a set declares; every inclusion (`SetRef.params`) may give its own value. */
export interface SetParamDef {
  readonly name: string;
  readonly type: SetParamType;
  readonly default: SetParamValue;
  readonly description?: string;
}

/** A named camera of a set (an output another document can cut to). Set coordinates. */
export interface SetCamera {
  readonly name: string;
  readonly position: Vec3;
  readonly target: Vec3;
  /** Vertical field of view in degrees. */
  readonly fov: number;
}

/**
 * A named point of a set (an output): where a zoom chain zooms in, where something from outside is put.
 * `up` is the direction a camera moves away along when it zooms out from here (default +Y; on a globe
 * the surface normal).
 */
export interface SetAnchor {
  readonly name: string;
  readonly position: Vec3;
  readonly up?: Vec3;
}

/** A named frame range of the set's own animation (an output another document can play). */
export interface SetClip {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

export const setRuleActions = ['show', 'hide', 'color', 'raise'] as const;
export type SetRuleAction = (typeof setRuleActions)[number];

/**
 * A parameter rule of the set (see core/sets/params.ts): when `when` holds for an object, `action` is
 * applied to it. Objects are picked by `ids` (ids, names or globs) and/or `meta` (every given key equal).
 */
export interface SetRule {
  readonly when: string;
  readonly ids?: readonly string[];
  readonly meta?: Readonly<Record<string, string | number | boolean>>;
  readonly action: SetRuleAction;
  /** 'color': #rrggbb; 'raise': metres (set units) added to the position's Y. */
  readonly value?: string | number;
}

/** Settings of a set document (format 'set'). Sky, sun and ground are the document's render settings. */
export interface SetSettings {
  /** Real-world metres per scene unit (1 for a normal scene, 1000 for a map in kilometres). Used by zoom chains. */
  readonly unitMeters: number;
  readonly params: readonly SetParamDef[];
  readonly cameras: readonly SetCamera[];
  readonly anchors: readonly SetAnchor[];
  readonly clips: readonly SetClip[];
  readonly rules: readonly SetRule[];
  /** Present when the set is a map (geo set). */
  readonly map?: MapSettings;
}

/** On a scene object: this object stands for a set that lives in its own file (an inclusion, not a copy). */
export interface SetRef {
  /** Absolute path of the set's .tessel file (or `builtin:<name>` for a built-in set such as the earth). */
  readonly path: string;
  /** Values of the set's parameters for this inclusion; missing ones use the set's defaults. */
  readonly params: Readonly<Record<string, SetParamValue>>;
  /** Frames the set's own animation is shifted by: it shows frame (document frame - offset). Default 0. */
  readonly frameOffset?: number;
}

export const setTransitions = ['cut', 'fade'] as const;
export type SetTransition = (typeof setTransitions)[number];

/**
 * A stretch of the document's timeline that shows another set instead of the document's own scene: the
 * set with its own sky, sun and ground, through the document's camera keys, which are read in the set's
 * coordinates during the shot.
 */
export interface SetShot {
  readonly id: string;
  readonly from: number;
  /** Last frame (included). */
  readonly to: number;
  readonly path: string;
  readonly params: Readonly<Record<string, SetParamValue>>;
  /** The set's own animation runs from this frame at the start of the shot. Default 0. */
  readonly setFrame?: number;
  /** How the shot begins: a hard cut, or (viewport video only: a cut as well, see docs) a fade. */
  readonly transition: SetTransition;
}

// ------------------------------------------------------------------------------------------------- maps

export const mapStyles = ['lowpoly', 'relief', 'paper'] as const;
export type MapStyle = (typeof mapStyles)[number];

export const mapFeatureKinds = ['country', 'state', 'district', 'river', 'city', 'other'] as const;
export type MapFeatureKind = (typeof mapFeatureKinds)[number];

/** A region of a map: its outline (for "everything in region X") and how it is drawn. */
export interface MapRegion {
  readonly name: string;
  readonly kind: MapFeatureKind;
  /** Outer rings in set units on the ground plane, as [x, z] pairs; holes are left out (they are rare). */
  readonly rings: readonly (readonly (readonly [number, number])[])[];
  /** Object ids of the region's extruded surface and its border. */
  readonly objectId: string;
  readonly borderId?: string;
  readonly labelId?: string;
  readonly color: string;
  /** Extra height in set units the region is lifted by (on top of the style's thickness). */
  readonly raise: number;
}

/** Map-specific settings of a set: the projection and the regions it was built from. */
export interface MapSettings {
  /** Projection centre [lon, lat] in degrees. */
  readonly center: readonly [number, number];
  readonly style: MapStyle;
  /** Regions by name. */
  readonly regions: Readonly<Record<string, MapRegion>>;
}

// ------------------------------------------------------------------------------------------- zoom chains

/** One scale of a zoom chain: a set and the point in it the camera zooms out from. */
export interface ZoomStep {
  readonly set: string;
  /** Name of an anchor of the set (or of a map region, marker or object); default: the set's centre. */
  readonly anchor?: string;
  /** Altitude in real metres at which the chain leaves this set for the next one; default from the set's size. */
  readonly until?: number;
}

/** A zoom chain as the user defined it; `zoom_chain` turns it into camera keys and set shots. */
export interface ZoomChain {
  readonly steps: readonly ZoomStep[];
  readonly from: number;
  /** Seconds. */
  readonly duration: number;
  /** Camera altitude above the first anchor at the start, real metres. */
  readonly startAltitude: number;
  /** Camera altitude above the last anchor at the end, real metres; default from the last set's size. */
  readonly endAltitude?: number;
  /** Angle of the camera away from straight down, degrees. */
  readonly tilt: number;
  /** Ids of the set shots the chain wrote (replaced when it is generated again). */
  readonly shotIds: readonly string[];
}

// --------------------------------------------------------------------------------------------- particles

export const particleKinds = ['laub', 'regen', 'funken', 'rauch'] as const;
export type ParticleKind = (typeof particleKinds)[number];

export const emitterShapes = ['point', 'box', 'disc'] as const;
export type EmitterShape = (typeof emitterShapes)[number];

/** A keyframe of the emission rate (particles per second). */
export interface RateKey {
  readonly frame: number;
  readonly value: number;
  readonly interpolation: KeyInterpolation;
}

/**
 * A particle system: the object's mesh is replaced by its particles at the displayed frame. Deterministic:
 * the particles at a frame depend only on these settings, the frame and the fps (core/particles).
 * Positions are in the object's local space (the emitter sits at its origin).
 */
export interface ParticleSystem {
  readonly kind: ParticleKind;
  readonly emitter: { readonly shape: EmitterShape; readonly size: Vec3 };
  /** Particles per second (when `rateKeys` is empty). */
  readonly rate: number;
  /** Keyframed rate; overrides `rate` when it has keys. */
  readonly rateKeys: readonly RateKey[];
  /** Seconds a particle lives. */
  readonly lifetime: number;
  /** Edge length of one particle in metres. */
  readonly size: number;
  /** Start speed in m/s (direction by kind). */
  readonly speed: number;
  /** Wind velocity in m/s, along the particle object's own axes. */
  readonly wind: Vec3;
  readonly seed: number;
  /** No more particles than this are drawn at one time (the oldest are left out). */
  readonly maxParticles: number;
  /** First frame particles are emitted at; earlier frames show none. */
  readonly startFrame: number;
}
