// Data model of the video production documents (requirements 8.2, 8.5, 8.6): episodes, series formats
// and storyboards, plus the figure rigs (8.4) that live in scene documents. DOM-free and immutable.
import type { Shading, Vec3 } from '../types';

/** Document formats of this module (appended to `docFormats` in core/types.ts). */
export const studioFormats = ['episode', 'series', 'storyboard'] as const;
export type StudioFormat = (typeof studioFormats)[number];

/**
 * A point in time of an episode: seconds, or an anchor resolved against the script timing at render time,
 * e.g. `"satz:16+0.2s"` (start of sentence 16 plus 0.2 s), `"satz:3.end-0.5"`, `"wort:42.mid"`, `"12.5s"`.
 * See core/studio/anchors.ts.
 */
export type TimeRef = number | string;

/** One spoken sentence of the script with its timing in seconds. */
export interface ScriptSentence {
  readonly text: string;
  readonly t0: number;
  readonly t1: number;
}

/** One spoken word: starts at `t`, lasts `d` seconds. */
export interface ScriptWord {
  readonly w: string;
  readonly t: number;
  readonly d: number;
}

/** The text track: what is said when (the import format of `episode.import_timing`). */
export interface Timing {
  readonly sentences: readonly ScriptSentence[];
  readonly words: readonly ScriptWord[];
}

/** A camera of a shot; `fov` is the vertical field of view in degrees. */
export interface ShotCamera {
  readonly position: Vec3;
  readonly target: Vec3;
  readonly fov: number;
}

/** One cut of the episode: a scene (set) seen through a camera for a time range. */
export interface Shot {
  readonly id: string;
  readonly name: string;
  /** The scene: a .tessel file path (a set or any model), or the name of an open document. */
  readonly scene: string;
  readonly from: TimeRef;
  readonly to: TimeRef;
  /** Fixed camera; absent = the scene's own animated camera (or an overview when it has none). */
  readonly camera?: ShotCamera;
  /** With `camera`: the camera moves (eased) to this one by the end of the shot. */
  readonly cameraEnd?: ShotCamera;
  /** Seconds into the scene's own animation at the start of the shot (when no animation clip plays). */
  readonly sceneStart: number;
  /** Viewport shading of the pictures; absent = the episode's. */
  readonly shading?: Shading;
}

/** An animation clip: plays a time range of a scene's own animation from `at` on. */
export interface AnimClip {
  readonly id: string;
  readonly name: string;
  /** Scene the clip belongs to (as in `Shot.scene`); absent = whatever scene the shot at that time shows. */
  readonly scene?: string;
  readonly at: TimeRef;
  /** Seconds of the scene animation: where the clip starts and (optionally) where it stops and holds. */
  readonly sceneFrom: number;
  readonly sceneTo?: number;
  readonly speed: number;
}

export const overlayKinds = ['subtitles', 'label', 'nametag', 'progress', 'question', 'title'] as const;
export type OverlayKind = (typeof overlayKinds)[number];

/** How one kind of overlay looks. Sizes are pixels of a frame 1080 pixels wide (scaled to the real width). */
export interface OverlayStyle {
  readonly font: string;
  readonly size: number;
  readonly bold: boolean;
  /** #rrggbb or #rrggbbaa. */
  readonly color: string;
  /** Box behind the text; null = none. */
  readonly background: string | null;
  readonly outline: string | null;
  readonly outlineWidth: number;
  readonly padding: number;
  readonly radius: number;
  readonly uppercase: boolean;
  /** Highlight colour: the spoken word, the current progress step, the correct answer. */
  readonly accent: string;
  /** Vertical place (0 = top, 1 = bottom) for overlays that have no position of their own. */
  readonly y: number;
  /** Colour rules: words matching `match` (case-insensitive; `/regex/` for a regular expression) get `color`. */
  readonly rules: readonly { readonly match: string; readonly color: string }[];
}

export type OverlayStyles = Readonly<Record<OverlayKind, OverlayStyle>>;

/** Something drawn over the pictures for a time range. Which fields apply depends on `kind`. */
export interface Overlay {
  readonly id: string;
  readonly kind: OverlayKind;
  readonly from: TimeRef;
  readonly to: TimeRef;
  /** label, nametag, title, question (the question). Subtitles take the script. */
  readonly text?: string;
  /** label: place on the frame, 0..1 from the top left. */
  readonly x?: number;
  readonly y?: number;
  /** nametag: the 3D point it follows (world space of the shot's scene)... */
  readonly point?: Vec3;
  /** ...or the scene object (id or name) it follows, plus `offset` (default [0, 0.4, 0] above its origin). */
  readonly object?: string;
  readonly offset?: Vec3;
  /** progress: the steps of the progress map and the current one (0-based). */
  readonly steps?: readonly string[];
  readonly current?: number;
  /** question: the answers, the correct one (0-based) and when it is revealed. */
  readonly answers?: readonly string[];
  readonly correct?: number;
  readonly revealAt?: TimeRef;
  /** subtitles: one sentence at a time with the spoken word highlighted ('words'), or plain ('sentence'). */
  readonly mode?: 'sentence' | 'words';
  /** Changes to the style the series format gives this kind. */
  readonly style?: Partial<OverlayStyle>;
}

export const audioKinds = ['voice', 'music', 'effect'] as const;
export type AudioKind = (typeof audioKinds)[number];

/** A point of a volume envelope: gain (1 = unchanged) at a time of the episode. */
export interface GainPoint {
  readonly at: TimeRef;
  readonly gain: number;
}

/** A sound on the audio track. */
export interface AudioClip {
  readonly id: string;
  readonly kind: AudioKind;
  /** The sound file; absent for an `effect` taken from the series format's effect library. */
  readonly path?: string;
  /** Name of an effect in the series format's library. */
  readonly effect?: string;
  readonly at: TimeRef;
  /** Seconds into the file where playing starts. */
  readonly offset: number;
  /** Seconds played; absent = to the end of the file (music: to the end of the episode when looping). */
  readonly duration?: number;
  /** Linear gain, 1 = as recorded. */
  readonly volume: number;
  readonly fadeIn: number;
  readonly fadeOut: number;
  readonly loop: boolean;
  /** Extra volume envelope (multiplied in), points sorted by time. */
  readonly envelope?: readonly GainPoint[];
  /** Music only: lowered under the voice (default true). */
  readonly duck?: boolean;
}

/** How music is lowered under the voice. */
export interface DuckSettings {
  /** Gain of the music while the voice speaks (0..1). */
  readonly gain: number;
  /** Seconds the music takes to go down (it starts that much before the voice). */
  readonly attack: number;
  /** Seconds it takes to come back up after the voice. */
  readonly release: number;
}

export const approvalStatuses = ['draft', 'approved', 'final'] as const;
export type ApprovalStatus = (typeof approvalStatuses)[number];

export interface ApprovalEntry {
  readonly version: number;
  readonly status: ApprovalStatus;
  /** ISO date. */
  readonly at: string;
  readonly note?: string;
}

/** A comment marker on the timeline. */
export interface StudioComment {
  readonly id: string;
  readonly at: TimeRef;
  readonly text: string;
  readonly author: string;
  readonly version: number;
  readonly resolved: boolean;
}

/** The content of an episode document. */
export interface Episode {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  /** Shading of the pictures (viewport look). */
  readonly shading: Shading;
  /** Colour of frames without a shot. */
  readonly background: string;
  /** The series format (a .tessel file of format "series", or the name of an open one); null = none. */
  readonly formatPath: string | null;
  /** Copy of that format from when it was last set or loaded, used when the file cannot be read. */
  readonly formatCache?: SeriesFormat;
  readonly timing: Timing;
  readonly shots: readonly Shot[];
  readonly clips: readonly AnimClip[];
  readonly overlays: readonly Overlay[];
  readonly audio: readonly AudioClip[];
  /** Overrides the format's ducking. */
  readonly duck?: DuckSettings;
  readonly version: number;
  readonly status: ApprovalStatus;
  readonly approvals: readonly ApprovalEntry[];
  readonly comments: readonly StudioComment[];
}

/** A title card shown at the start (intro) or end (outro) of every episode of a series. */
export interface TitleCard {
  readonly text: string;
  readonly seconds: number;
  /** Colour behind the text (#rrggbbaa allowed). */
  readonly background: string;
}

/** A sound of the series' effect library. */
export interface EffectSound {
  readonly name: string;
  readonly path: string;
  readonly volume: number;
}

/** The content of a series format document: what its episodes inherit. */
export interface SeriesFormat {
  readonly name: string;
  readonly styles: OverlayStyles;
  readonly intro: TitleCard | null;
  readonly outro: TitleCard | null;
  /** Music under every episode that has no music clip of its own; null = none. */
  readonly music: { readonly path: string; readonly volume: number } | null;
  readonly effects: readonly EffectSound[];
  readonly voice: { readonly name: string; readonly speed: number; readonly volume: number; readonly notes: string };
  /** Free text, e.g. "Zuschauer immer siezen". */
  readonly languageRules: string;
  readonly duck: DuckSettings;
}

/** One cell of a storyboard: the picture of a sentence. */
export interface StoryboardFrame {
  /** 1-based sentence number. */
  readonly sentence: number;
  /** Preview picture (PNG base64), absent until rendered. */
  readonly image?: string;
  readonly approved: boolean;
  readonly comments: readonly StudioComment[];
}

/** The content of a storyboard document: an episode plan and one picture per sentence. */
export interface Storyboard {
  readonly episode: Episode;
  readonly frames: readonly StoryboardFrame[];
  readonly status: 'draft' | 'approved';
}

// ---- figures (8.4) ---------------------------------------------------------------------------------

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
