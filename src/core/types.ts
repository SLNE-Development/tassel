// Core data model. Everything in src/core is DOM-free.
// All state is immutable: commands produce new objects, which makes undo a stack of DocStates.
// Conventions: Y is up, units are meters, rotations are Euler XYZ in degrees.

import type { JobService } from './jobs';
import type { UpdateService } from './update';
import type { AgentToolsService } from './agent/service';
import type { ItemDocSettings } from './minecraft/items/types';
import type { MinecraftAssetsService } from './minecraftAssets';
import type { ModelFileService } from './modelFiles';
import type { PixelOp, TextureTransform } from './pixelOps';
import type { Preferences } from './preferences';
import type { RenderService, RenderSettings } from './render';
import type { ParticleSystem, SetRef, SetSettings, SetShot, ZoomChain } from './sets/types';
import type { StudioShot, ViewportRenderer } from './studio';
import type { TextureLibraryService, TextureLink } from './textureLibrary';
import type { VideoService } from './video';
import type { WorldState } from './world/types';
import type { StudioService } from './studio/service';
import type { Episode, FigureRig, SeriesFormat, Storyboard } from './studio/types';

export type Vec3 = [number, number, number];

/** Polygon mesh: flat xyz positions and faces as vertex index loops (CCW seen from outside). */
export interface PolyMesh {
  readonly positions: readonly number[];
  readonly faces: readonly (readonly number[])[];
  /**
   * Optional texture coordinates per face corner: `uvs[f]` holds u,v for every corner of `faces[f]`
   * (length = 2 * faces[f].length), v pointing up. Absent = the mesh has not been unwrapped.
   */
  readonly uvs?: readonly (readonly number[])[];
}

export const textureMimeTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;

/** An image stored inside the document. */
export interface Texture {
  readonly id: string;
  readonly name: string;
  readonly mimeType: (typeof textureMimeTypes)[number];
  /** The encoded image file as base64 (no data: prefix). */
  readonly data: string;
  readonly width: number;
  readonly height: number;
  /**
   * Paint layers, bottom first. Present on textures created or edited by painting; `data` is then
   * always the flattened PNG of the visible layers, so renderers and exporters only ever need `data`.
   */
  readonly layers?: readonly PaintLayer[];
  /** Minecraft documents: where the texture lives in a resource pack. `name` is its file name without .png. */
  readonly java?: JavaTextureRef;
  /**
   * Linked to a texture library file (core/textureLibrary.ts) instead of being only embedded: the image is
   * loaded from the library on open and when the file changes, written back on save, and exported by
   * this location. `data` stays a cached copy, so the document also opens without the library.
   */
  readonly link?: TextureLink;
  /**
   * An animated (flipbook) texture: the image is a vertical strip of square frames (frame height = width),
   * played in order. Written as the texture's `.png.mcmeta` on export.
   */
  readonly animation?: TextureAnimation;
}

/** Playback of a flipbook texture, as Minecraft's `.mcmeta` "animation" section. */
export interface TextureAnimation {
  /** Game ticks (1/20 s) each frame is shown, >= 1. */
  readonly frametime: number;
  /** Blend between frames while one is shown. */
  readonly interpolate: boolean;
}

export const blendModes = ['normal', 'multiply', 'screen', 'overlay', 'add'] as const;
export type BlendMode = (typeof blendModes)[number];

/** One layer of a painted texture: a PNG of the texture's size with alpha. */
export interface PaintLayer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  /** 0..1 */
  readonly opacity: number;
  readonly blend: BlendMode;
  /** PNG as base64 (no data: prefix), same pixel size as the texture. */
  readonly data: string;
}

export const textureSlots = ['baseColor', 'normal', 'roughness', 'metallic', 'emissive', 'occlusion'] as const;
export type TextureSlot = (typeof textureSlots)[number];

/** PBR material (metallic-roughness, as in glTF). Colours are #rrggbb in sRGB. */
export interface Material {
  readonly id: string;
  readonly name: string;
  readonly baseColor: string;
  readonly metallic: number;
  readonly roughness: number;
  readonly emissive: string;
  readonly emissiveStrength: number;
  /** Strength of the normal map. */
  readonly normalScale: number;
  /** Texture id per slot. Scalar maps (roughness, metallic, occlusion) are read from the image's luminance. */
  readonly maps: Readonly<Partial<Record<TextureSlot, string>>>;
}

export interface Transform {
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly scale: Vec3;
}

/** An undirected edge as a vertex index pair with a < b. */
export type Edge = readonly [number, number];

export const modifierTypes = ['mirror', 'subdivision', 'array', 'boolean'] as const;
export type ModifierType = (typeof modifierTypes)[number];

export const booleanOperations = ['union', 'difference', 'intersect'] as const;
export type BooleanOperation = (typeof booleanOperations)[number];

interface ModifierBase {
  readonly id: string;
  /** Disabled modifiers are skipped when the object is evaluated. */
  readonly enabled: boolean;
}

/** Non-destructive operations, evaluated top to bottom on the object's base mesh (in local space). */
export type Modifier =
  | (ModifierBase & {
      readonly type: 'mirror';
      /** Mirror across the local planes x=0 / y=0 / z=0. */
      readonly axes: { readonly x: boolean; readonly y: boolean; readonly z: boolean };
      /** Vertices closer than this to the mirror plane are welded. */
      readonly mergeDistance: number;
    })
  | (ModifierBase & { readonly type: 'subdivision'; /** Catmull-Clark levels, 1-4. */ readonly levels: number })
  | (ModifierBase & {
      readonly type: 'array';
      readonly count: number;
      /** Offset per copy, in local units or (see `offsetSpace`) in world meters. */
      readonly offset: Vec3;
      /** Euler XYZ in degrees by which each copy is turned further than the one before it. */
      readonly rotation: Vec3;
      /** Local point the per-copy rotation turns about. */
      readonly pivot: Vec3;
      /**
       * 'world': `offset` is along the world axes in meters for the object's current rotation and scale. It
       * moves rigidly with the object: commands that change rotation or scale re-express it (modifiers/worldOffsets.ts).
       */
      readonly offsetSpace: 'local' | 'world';
    })
  | (ModifierBase & {
      readonly type: 'boolean';
      readonly operation: BooleanOperation;
      /** The other object; null (or a missing object) makes the modifier a no-op. */
      readonly targetId: string | null;
    });

export interface SceneObject {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly transform: Transform;
  /** The editable base mesh. What is rendered and exported is this mesh after `modifiers`. */
  readonly mesh: PolyMesh;
  readonly modifiers: readonly Modifier[];
  /** Smooth (averaged vertex normals) instead of flat shading. */
  readonly smooth: boolean;
  /** The group this object is filed under, or null at top level. */
  readonly groupId: string | null;
  /** The object's material (a key of `DocState.materials`), or null for the default clay look. */
  readonly materialId: string | null;
  /**
   * Present on Minecraft cuboid elements (Minecraft documents only). `mesh` is then always derived from it
   * (core/minecraft/cuboid.ts) and never edited directly; the object's origin (`transform.position`) is the
   * element's rotation origin (pivot) and `transform.rotation` its rotation. Scale is always [1, 1, 1].
   */
  readonly cuboid?: Cuboid;
  /**
   * Free-form metadata (`scene.set_meta`), e.g. `{ kind: 'baum', grundstueck: 11 }`. World tools tag what they
   * generate with `kind` ('road' | 'water' | 'terrain' | 'building' | 'bridge'). Selectable as `@meta:key=value`;
   * also used by scene checks and set parameter rules (core/sets/params.ts).
   */
  readonly meta?: Readonly<Record<string, MetaValue>>;
  /** Present on an inclusion of a set: the object stands for the set's content (core/sets). Its mesh is empty. */
  readonly setRef?: SetRef;
  /** Present on a particle object: its mesh is replaced by the particles at the shown frame (core/particles). */
  readonly particles?: ParticleSystem;
  /**
   * Present on placed assets (prefab instances, core/assets): `mesh` is then always the asset's shared mesh
   * (the same object for every instance; never stored in the file) and `materialId` its first part's material.
   */
  readonly asset?: AssetRef;
  /**
   * Present on instance sets (core/instances): the object draws its (asset) mesh once per item, each item's
   * transform applied inside the object's own `transform`. Instance sets always have `asset` too.
   */
  readonly instances?: InstanceSet;
}

/** A metadata value. */
export type MetaValue = string | number | boolean;

/** How an object refers to an asset of the document (`DocState.assets`). */
export interface AssetRef {
  /** Key of `DocState.assets`. */
  readonly id: string;
  /** Material per asset part name (or '*' for every part): a document material id that replaces the part's own. */
  readonly overrides?: Readonly<Record<string, string>>;
}

/** One instance of an instance set. Rotation is Euler XYZ in degrees. */
export interface InstanceItem {
  /** Unique within its set. */
  readonly id: string;
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly scale: Vec3;
  /** Absent = visible. */
  readonly visible?: boolean;
  readonly meta?: Readonly<Record<string, MetaValue>>;
}

/** Many copies of one asset, drawn instanced (core/instances). */
export interface InstanceSet {
  readonly items: readonly InstanceItem[];
  /** Animation of single instances by instance id (evaluated with the document animation's fps). */
  readonly tracks?: Readonly<Record<string, ObjectTrack>>;
  /** Instance ids selected inside the set (UI highlight; `instances.select`). */
  readonly selected?: readonly string[];
}

/** One mesh of an asset with its own material. Parts are concatenated (in order) into the asset's `mesh`. */
export interface AssetPart {
  readonly name: string;
  /** Range of faces of the asset mesh that belong to this part. */
  readonly faceStart: number;
  readonly faceCount: number;
  /** Document material id (the asset's materials are copied into the document), or null for the clay look. */
  readonly materialId: string | null;
}

/** A reusable model (prefab). Instances refer to it by id; its geometry is held here once. */
export interface AssetDef {
  readonly id: string;
  readonly name: string;
  /** The .tessel file it was read from, or null for an asset made from objects of this document. */
  readonly path: string | null;
  readonly tags: readonly string[];
  /** All parts in one mesh (in the asset's own space). Shared by every instance. */
  readonly mesh: PolyMesh;
  readonly smooth: boolean;
  readonly parts: readonly AssetPart[];
  /** Bumped by every reload. */
  readonly revision: number;
  /** Small preview image (PNG base64) made by the screenshot service; absent until made. */
  readonly thumbnail?: string;
}

/** A named reusable area (`area.define`), e.g. a forest outline for `scatter`. Polygon in world XZ. */
export interface AreaDef {
  readonly id: string;
  readonly name: string;
  /** [x, z] points, at least 3, in order (either winding). */
  readonly polygon: readonly (readonly [number, number])[];
  /** 'wald' | 'feld' | 'wiese' | 'sport' | anything else. */
  readonly kind: string;
}

/** The six faces of a cuboid, also the directions of cullface and shade_direction_override. */
export const cuboidFaces = ['north', 'east', 'south', 'west', 'up', 'down'] as const;
export type CuboidFaceName = (typeof cuboidFaces)[number];

export const uvRotations = [0, 90, 180, 270] as const;
export type UvRotation = (typeof uvRotations)[number];

/** One face of a cuboid element. */
export interface CuboidFace {
  /** Disabled faces are not exported (and drawn as holes). */
  readonly enabled: boolean;
  /** Texture id (a key of `DocState.textures`), or null for none (exported as "#missing"). */
  readonly texture: string | null;
  /**
   * The texture variable (without "#") the face refers to. Without a texture: one the model does not define, e.g.
   * in a template. With one: the name it uses for that texture, valid only while the texture has it as key or alias,
   * or a reference leads to it; absent = the texture's own key.
   */
  readonly variable?: string;
  /** [x1, y1, x2, y2] in UV pixels (the document's texture size; y down). x1 > x2 mirrors. */
  readonly uv: readonly [number, number, number, number];
  /** Clockwise texture rotation on the face. */
  readonly rotation: UvRotation;
  /** null = no tint. */
  readonly tintIndex: number | null;
  readonly cullface: CuboidFaceName | null;
}

/**
 * A Minecraft Java cuboid element. Positions are in pixels (1 px = 1/16 m) RELATIVE TO THE OBJECT'S ORIGIN
 * (the pivot); model-space from/to are origin + from / origin + to (core/minecraft/space.ts converts).
 */
export interface Cuboid {
  readonly from: Vec3;
  readonly to: Vec3;
  /** Pixels added on every side (exported into from/to). */
  readonly inflate: number;
  /** Axes on which the exported from/to are swapped (from > to shows the inner faces); absent = none. */
  readonly swapped?: readonly [boolean, boolean, boolean];
  readonly rescale: boolean;
  readonly shade: boolean;
  /** 0..15 */
  readonly lightEmission: number;
  readonly shadeDirectionOverride: CuboidFaceName | null;
  readonly locked: boolean;
  /** false = left out of the exported model. */
  readonly export: boolean;
  /** Marker colour index 0..7 (outliner / marker view). */
  readonly color: number;
  readonly faces: Readonly<Record<CuboidFaceName, CuboidFace>>;
}

/**
 * An organisational folder for objects and other groups. It has no transform of its own:
 * "selecting a group" means selecting the objects inside it. Helpers are in core/groups.ts.
 */
export interface Group {
  readonly id: string;
  readonly name: string;
  /** The group this group is nested in, or null at top level. Never forms a cycle. */
  readonly parentId: string | null;
  /** Minecraft documents: the group's pivot in model-space pixels (exported in "groups"). Absent = [8, 8, 8]. */
  readonly pivot?: Vec3;
}

export const elementModes = ['vertex', 'edge', 'face'] as const;
export type ElementMode = (typeof elementModes)[number];

/**
 * Edit mode: one object's base mesh is being edited. Only the array that matches `elementMode`
 * holds the selection; the other two are empty. Use the helpers in mesh/selection.ts to get the
 * selection as another element kind. Indices refer to `objects[objectId].mesh`.
 */
export interface EditState {
  readonly objectId: string;
  readonly elementMode: ElementMode;
  readonly vertices: readonly number[];
  readonly edges: readonly Edge[];
  readonly faces: readonly number[];
}

export const keyInterpolations = ['linear', 'smooth', 'step'] as const;
/** How a value gets from one key to the NEXT one: straight, eased in and out, or held and then jumping. */
export type KeyInterpolation = (typeof keyInterpolations)[number];

/** A keyframe: the value of one channel at an integer frame (>= 0). */
export interface Key<T> {
  readonly frame: number;
  readonly value: T;
  /** Applies from this key to the next one. */
  readonly interpolation: KeyInterpolation;
}

/**
 * The animated channels of one object. Every array is sorted by frame with at most one key per frame; a
 * channel without keys (absent) keeps the object's static value. After the last key the value holds;
 * before the first key see `holdBefore`. `visible` always switches at its keys.
 */
export interface ObjectTrack {
  readonly position?: readonly Key<Vec3>[];
  /** Euler XYZ in degrees; between two keys the rotation takes the shortest way (see core/animation.ts). */
  readonly rotation?: readonly Key<Vec3>[];
  readonly scale?: readonly Key<Vec3>[];
  readonly visible?: readonly Key<boolean>[];
  /**
   * Per channel: what applies BEFORE its first key. true = the first key's value holds; false = the
   * object's static value. Absent: true for position / rotation / scale, false for visible (core/animation.ts).
   */
  readonly holdBefore?: Readonly<Partial<Record<'position' | 'rotation' | 'scale' | 'visible', boolean>>>;
}

/** How the camera moves during a shot of a shot list (core/cameraShots.ts). */
export const shotMoves = ['static', 'push', 'pan', 'crane', 'orbit'] as const;
export type ShotMove = (typeof shotMoves)[number];

/** One shot of the camera shot list: the frames `from` .. `to - 1`, cut hard to the next shot. */
export interface CameraShot {
  readonly name: string;
  readonly from: number;
  /** Exclusive: the shot shows the frames from .. to - 1. */
  readonly to: number;
  readonly position: Vec3;
  readonly target: Vec3;
  readonly fov: number;
  readonly move: ShotMove;
  readonly ease: 'linear' | 'smooth';
  /** Strength of the move: push = meters towards the target, pan / orbit = degrees, crane = meters up. Absent: the move's default. */
  readonly amount?: number;
}

/** A frame range of one channel that a motion command wrote (for warnings about two motions on the same frames). */
export interface AnimWrite {
  /** Object id, or '' for the camera. */
  readonly id: string;
  readonly channel: 'position' | 'rotation' | 'scale' | 'visible' | 'camera';
  readonly from: number;
  readonly to: number;
  /** Command id that wrote it, e.g. 'anim.add_motion' or 'anim.preset:pop'. */
  readonly by: string;
}

/** A keyframe of the animated camera; `fov` is the vertical field of view in degrees. */
export interface CameraKey {
  readonly frame: number;
  readonly position: Vec3;
  readonly target: Vec3;
  readonly fov: number;
  readonly interpolation: KeyInterpolation;
}

/** Keyframe animation of a document. Frames are integers from 0; time in seconds = frame / fps. Helpers: core/animation.ts. */
export interface Animation {
  /** Frames per second, 1..120. */
  readonly fps: number;
  /** Length in frames, 1..100000: the animation shows the frames 0 .. frameCount - 1. */
  readonly frameCount: number;
  /** Tracks by object id; only objects that have at least one key. */
  readonly tracks: Readonly<Record<string, ObjectTrack>>;
  /** Camera keys sorted by frame, at most one per frame. Empty: the camera is not animated. */
  readonly camera: readonly CameraKey[];
  /** The camera shot list the camera keys were made from (camera.shots_set); absent = none. */
  readonly shots?: readonly CameraShot[];
  /** Frame ranges written by motion commands, oldest first (core/animWrites.ts); absent = none. */
  readonly writes?: readonly AnimWrite[];
}

/** The undoable part of a document. */
export interface DocState {
  readonly objects: Readonly<Record<string, SceneObject>>;
  /** Object ids in outliner order. */
  readonly order: readonly string[];
  readonly groups: Readonly<Record<string, Group>>;
  /** All group ids (exactly the keys of `groups`); siblings are shown in this relative order. */
  readonly groupOrder: readonly string[];
  /** Materials by id, in no particular order. Unused materials stay until deleted explicitly. */
  readonly materials: Readonly<Record<string, Material>>;
  /** Embedded images by id, in no particular order. */
  readonly textures: Readonly<Record<string, Texture>>;
  readonly selection: readonly string[];
  /** Last selected object; the gizmo attaches to it. Always part of `selection` or null. */
  readonly activeId: string | null;
  /** Set while in edit mode, null in object mode. */
  readonly edit: EditState | null;
  /** Keyframe animation; absent = nothing is animated. `objects` always holds the static (un-animated) values. */
  readonly animation?: Animation;
  /** How the document is rendered to pictures (render.* commands; see core/render.ts). Absent = the defaults. */
  readonly render?: RenderSettings;
  /** What kind of document this is (core/formats.ts). Absent = 'free'. Never changes after creation. */
  readonly format?: DocFormat;
  /** Model settings of a Minecraft document; present exactly when `format` is 'minecraft_java' or 'minecraft_factory'. */
  readonly java?: JavaModelSettings;
  /** Machine definition of a factory model (core/minecraft/factory); present exactly when `format` is 'minecraft_factory'. */
  readonly factory?: FactoryMachine;
  /** The item definition of a Minecraft item definition document; present exactly when `format` is 'minecraft_item'. */
  readonly item?: ItemDocSettings;
  /** Source data of the world tools (roads, terrain, water, building blocks; core/world). Absent = none. */
  readonly world?: WorldState;
  /** Set settings (parameters, outputs, map data); present exactly when `format` is 'set' (core/sets). */
  readonly set?: SetSettings;
  /** Stretches of the timeline that show another set (with its own sky and light) instead of this scene. */
  readonly setShots?: readonly SetShot[];
  /** The zoom chain definition last generated in this document (zoom.chain). */
  readonly zoomChain?: ZoomChain;
  /** The episode of an 'episode' document (core/studio). */
  readonly episode?: Episode;
  /** The series format of a 'series' document (core/studio). */
  readonly series?: SeriesFormat;
  /** The storyboard of a 'storyboard' document (core/studio). */
  readonly storyboard?: Storyboard;
  /** Character rigs by id, whose parts are objects of this document (core/studio/figure.ts). */
  readonly figures?: Readonly<Record<string, FigureRig>>;
  /** Assets (prefabs) placed in this document, by id (core/assets). Absent = none. */
  readonly assets?: Readonly<Record<string, AssetDef>>;
  /** Named areas (`area.define`), by id. Absent = none. */
  readonly areas?: Readonly<Record<string, AreaDef>>;
}

export const docFormats = ['free', 'minecraft_java', 'minecraft_item', 'minecraft_factory', 'set', 'episode', 'series', 'storyboard'] as const;
/**
 * 'free': a general 3D model (polygon meshes). 'minecraft_java': a Minecraft Java block/item model (cuboids).
 * 'minecraft_item': a Minecraft Java item model definition (assets/<ns>/items/<id>.json; no scene objects).
 * 'minecraft_factory': a Minecraft Java model plus a machine definition (ports, footprint, facings) for a server plugin.
 * 'set': a free 3D scene with its own sky, light, ground and timeline that other documents include by reference (core/sets).
 */
export type DocFormat = (typeof docFormats)[number];

/** Which way resources flow through a factory port, seen from the machine. */
export const portKinds = ['input', 'output', 'bidirectional'] as const;
export type PortKind = (typeof portKinds)[number];

/** A JSON value of a free-form factory property. */
export type FactoryValue = string | number | boolean;

/**
 * A connection point of a factory machine: where a conveyor, pipe, cable... attaches and what flows there.
 * Coordinates are model-space pixels of the model's own block (the anchor block spans 0..16).
 */
export interface FactoryPort {
  /** Internal identity, stable while the port is edited (the user-facing `id` can change). */
  readonly uid: string;
  /** The id the plugin sees, e.g. 'input' or 'fuel_in'; unique per machine. */
  readonly id: string;
  /** Display label; '' = none. */
  readonly name: string;
  readonly kind: PortKind;
  /** What flows: a built-in resource ('item', 'fluid', 'energy', ...) or a custom id such as 'mymod:steam'. */
  readonly resource: string;
  /** What attaches: a built-in connector ('conveyor', 'pipe', 'cable', ...) or a custom id. */
  readonly connector: string;
  /** The block face the port opens to (= its outward direction); null = not set yet (a validation error). */
  readonly face: CuboidFaceName | null;
  /** Centre of the port opening in model pixels, on the pixel grid. */
  readonly position: Vec3;
  /** Width and height of the opening in pixels, on the face plane. */
  readonly size: readonly [number, number];
  /** How much the port buffers (plugin-defined unit), or null. */
  readonly capacity: number | null;
  /** Throughput per tick (plugin-defined unit), or null. */
  readonly rate: number | null;
  readonly tags: readonly string[];
  readonly properties: Readonly<Record<string, FactoryValue>>;
}

/** Machine-level settings of a factory model. */
export interface FactoryMachine {
  /** Namespaced machine id, e.g. 'factory:crusher'. */
  readonly id: string;
  readonly displayName: string;
  /** Size in blocks [x, y, z] (multi-block machines are larger than 1). */
  readonly footprint: Vec3;
  /** The footprint cell the model's own block (model px 0..16) sits in. */
  readonly anchor: Vec3;
  /** Facings the machine may be placed with. The model is always authored facing north (core/minecraft/factory/rotation.ts). */
  readonly facings: readonly CuboidFaceName[];
  /** The facing the plugin uses when none is given; one of `facings`. */
  readonly defaultFacing: CuboidFaceName;
  readonly properties: Readonly<Record<string, FactoryValue>>;
  /** In outliner order. */
  readonly ports: readonly FactoryPort[];
}

export const guiLights = ['side', 'front'] as const;

/** Settings of a Minecraft Java block/item model (the model JSON's root keys). */
export interface JavaModelSettings {
  /** Target version id (core/minecraft/versions.ts), e.g. '26.3'. */
  readonly version: string;
  /** File name of the model without .json, e.g. 'my_block'. */
  readonly fileName: string;
  /** e.g. 'block/cube_all' or 'minecraft:item/generated'; '' = none. */
  readonly parent: string;
  readonly ambientOcclusion: boolean;
  /** null = not written (Minecraft's default, side). */
  readonly guiLight: (typeof guiLights)[number] | null;
  /** UV size [width, height] in pixels; face UVs are in these units. Default [16, 16]. */
  readonly textureSize: readonly [number, number];
  readonly credit: string;
  /** Texture id used as "particle", or null. */
  readonly particle: string | null;
  /**
   * Display transforms per slot ({ rotation, translation, scale }), as read from a file or set in the Display
   * workspace (core/minecraft/display.ts). Unknown slots and fields are kept verbatim.
   */
  readonly display?: Readonly<Record<string, unknown>>;
  /** Root keys of an imported model that Tessel does not understand, written back unchanged on export. */
  readonly extra?: Readonly<Record<string, unknown>>;
  /**
   * Texture variables whose value is another variable (`"particle": "#all"`) that this model does not define
   * itself but inherits from its parent. Written back into "textures" on export.
   */
  readonly textureRefs?: Readonly<Record<string, string>>;
  /** The file the model was opened from, for finding its parent models in the same resource pack. */
  readonly sourcePath?: string;
  /** What the parent chain provides, when it is shown (read-only) in the viewport; absent = parent reference only. */
  readonly inherited?: JavaInherited;
}

/** A texture image of a parent model, PNG base64. */
export interface JavaImage {
  readonly data: string;
  readonly width: number;
  readonly height: number;
}

/** A snapshot of a Minecraft model's parent chain (core/minecraft/parents.ts). Never exported; shown read-only. */
export interface JavaInherited {
  /** Normalised ids, nearest parent first; a built-in root (`minecraft:builtin/generated`) is included. */
  readonly chain: readonly string[];
  /** 'generated': items drawn from their layer0..4 textures; 'entity': drawn by code. */
  readonly builtin: 'generated' | 'entity' | null;
  /** Texture variables of the chain merged (nearer parents win), as written (`#var` references kept). */
  readonly textures: Readonly<Record<string, string>>;
  /** The "elements" of the nearest parent that has any, as JSON; null if none has. */
  readonly elements: readonly unknown[] | null;
  readonly textureSize: readonly [number, number] | null;
  /** Display transforms of the chain merged per context. */
  readonly display: Readonly<Record<string, unknown>>;
  /** Images of the inherited textures by normalised id (`minecraft:block/stone`). */
  readonly images: Readonly<Record<string, JavaImage>>;
  /** Parent models and textures that could not be found. */
  readonly missing: readonly string[];
}

/** Minecraft Java texture location; the JSON reference is `namespace:folder/name` (namespace left out when 'minecraft'). */
export interface JavaTextureRef {
  /** e.g. 'minecraft' or 'mymod'. */
  readonly namespace: string;
  /** e.g. 'block' or 'item/tools'; '' = directly under textures/. */
  readonly folder: string;
  /** The texture variable in the model's "textures", e.g. '0', 'side', 'all'. Unique per document. */
  readonly key: string;
  /** The other variables that use the same image, written back like `key`; unique per document; absent = none. */
  readonly aliases?: readonly string[];
  /** Other fields of a texture written as an object (`force_translucent`), written back on export; absent = plain string. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** What produced one undo snapshot of a document: the History panel's label for it (core/history.ts). */
export interface HistoryStep {
  /** Id of the command that made the change (its localised title is the label). */
  readonly command: string;
  /** A short detail, e.g. the name of the object it changed. */
  readonly detail?: string;
  /** When the change was made, in ms since the epoch. */
  readonly time: number;
  /** The document as it was created or opened, by `command`. */
  readonly origin?: true;
}

export interface Doc {
  readonly id: string;
  readonly name: string;
  readonly filePath: string | null;
  readonly dirty: boolean;
  readonly state: DocState;
  readonly past: readonly DocState[];
  readonly future: readonly DocState[];
  /** What produced `state`. */
  readonly step: HistoryStep;
  /** What produced each entry of `past` (same length and order). */
  readonly pastSteps: readonly HistoryStep[];
  /** What produced each entry of `future` (same length and order). */
  readonly futureSteps: readonly HistoryStep[];
  /**
   * Set while an AI client works in the document (document.new / file_open with `locked: true`, or
   * document.lock): the tab shows a lock, and closing it in the UI asks first. Not saved with the file.
   */
  readonly locked?: DocLock;
}

export interface DocLock {
  /** Who holds the lock; only agents lock documents today. */
  readonly by: 'agent';
  /** Shown with the lock, e.g. what the agent is doing. */
  readonly note?: string;
  /** ms since the epoch. */
  readonly since: number;
}

export const workspaces = ['modeling', 'uv', 'paint', 'display'] as const;
export type Workspace = (typeof workspaces)[number];

export const shadings = ['solid', 'wireframe', 'material'] as const;
export type Shading = (typeof shadings)[number];

export const tools = ['select', 'move', 'rotate', 'scale'] as const;
export type Tool = (typeof tools)[number];

export const viewPresets = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'] as const;
export type ViewPreset = (typeof viewPresets)[number];

export interface AppState {
  /** App-wide settings; see core/preferences.ts. Not part of any document's undo history. */
  readonly preferences: Preferences;
  readonly docs: Readonly<Record<string, Doc>>;
  /** Document ids in tab order. */
  readonly docOrder: readonly string[];
  readonly activeDocId: string;
  readonly workspace: Workspace;
  readonly shading: Shading;
  readonly tool: Tool;
  /** What the viewport draws with (core/studio.ts); absent = the editor look ('viewport'). */
  readonly renderer?: ViewportRenderer;
}

export interface CameraPose {
  position: Vec3;
  target: Vec3;
}

/** A camera for one screenshot only; `fov` is the vertical field of view in degrees (default: the viewport's). */
export interface ScreenshotCamera {
  position: Vec3;
  target: Vec3;
  fov?: number;
}

export type ScreenshotView = ViewPreset | 'current' | ScreenshotCamera;

/** Nothing here changes the user's camera, shading, selection or the visibility of objects in the document. */
export interface ScreenshotOptions {
  /** Size of the whole image, also when it shows several views. */
  width: number;
  height: number;
  /** 'current' uses the user's camera; a preset renders from that direction without moving the user's camera. */
  view: ViewPreset | 'current';
  /** Fit into the frame: all objects the screenshot shows, or just the objects with these ids (always done for presets). */
  fit: boolean | readonly string[];
  /** Render from this camera instead of `view`. */
  camera?: ScreenshotCamera;
  /** Several views on one sheet, each with a caption; replaces `view` and `camera`. */
  views?: readonly ScreenshotView[];
  /** Object ids left out of this screenshot. */
  hideIds?: readonly string[];
  /** If given, only these objects are shown. */
  onlyIds?: readonly string[];
  /** Shading for this screenshot (default: the viewport's). */
  shading?: Shading;
  /** Surfaces semi-transparent with all edges drawn, so that hidden parts show through. */
  xray?: boolean;
  /**
   * Render the state that is passed with the call from a scene of its own even when the document is the
   * visible one (as documents in the background always are), instead of the scene on screen: for pictures
   * of the document at another frame of its animation than the one the viewport shows.
   */
  offscreen?: boolean;
  /** Draw with the studio renderer (src/studio) and these settings instead of the editor look. */
  studio?: StudioShot;
  /** Extra images of the same picture, drawn with exactly its camera (single views only). */
  passes?: ShotPasses;
  /** Encoding of the returned image (default PNG); `imageQuality` for JPEG / WebP (0..1). */
  imageType?: 'image/png' | 'image/jpeg' | 'image/webp';
  imageQuality?: number;
}

/** Extra images of a picture: linear depth and an object-id mask. */
export interface ShotPasses {
  /**
   * 16-bit greyscale PNG of the distance along the viewing direction, from `near` (0) to `far` (65535):
   * true = the clip planes of the picture, or a fixed range (the same for every frame of a sequence).
   */
  depth?: boolean | { near: number; far: number };
  /** 8-bit RGB PNG with every object in its own colour (`idColor` of its index in this list); black = nothing. */
  ids?: readonly string[];
}

/** The extra images of one picture (base64 PNGs) and what their values mean. */
export interface ShotPassImages {
  depth?: { base64: string; near: number; far: number };
  ids?: { base64: string };
}

/**
 * A run of pictures of one document, e.g. the frames of a video. The scene is kept between the pictures,
 * so only what moved is updated; the scene on screen is never touched. `end` must be called when done.
 */
export interface ShotSequence {
  /**
   * Draws `state` (the document at one moment) into `target`, an HTMLCanvasElement or OffscreenCanvas
   * (opaque here, as core is DOM-free) that is resized to the picture. Selection highlights and
   * edit-mode overlays are drawn as `state` has them.
   */
  shot(opts: ScreenshotOptions, state: DocState, target: unknown): Promise<Omit<ScreenshotResult, 'base64'>>;
  end(): void;
}

/** What one view of a screenshot shows. */
export interface ScreenshotViewInfo {
  name: string;
  cameraPosition: Vec3;
  cameraTarget: Vec3;
  /** Vertical field of view in degrees. */
  fov: number;
  /** In words, e.g. `camera at +Z looking toward -Z`. */
  direction: string;
  /** The world directions that point right and up in the image, e.g. `+X` and `+Y`. */
  imageRight: string;
  imageUp: string;
  /** Where this view is in the image, in pixels from the top left (the whole image for a single view). */
  rect: { x: number; y: number; width: number; height: number };
}

export interface ScreenshotResult {
  /** PNG as base64 (no data: prefix). */
  base64: string;
  views: ScreenshotViewInfo[];
  width: number;
  height: number;
  backend: 'webgpu' | 'webgl2';
  /** The extra images asked for with `passes`. */
  passes?: ShotPassImages;
  /** MIME type of `base64` when another than PNG was asked for. */
  mimeType?: string;
}

/** The open document a viewport call is about: its id and its current state. */
export interface ViewDocument {
  id: string;
  state: DocState;
}

/**
 * Implemented by src/viewport, registered on mount.
 *
 * Every method takes the document it is about (default: the visible one). For a document that is not
 * the visible tab nothing the user sees changes: a screenshot renders that document off-screen, and
 * the camera methods read / write its remembered camera - the one the user gets when they switch to
 * its tab and that `view: 'current'` screenshots of it use.
 */
export interface ViewportService {
  screenshot(opts: ScreenshotOptions, doc?: ViewDocument): Promise<ScreenshotResult>;
  /** Starts a run of pictures of a document (see `ShotSequence`). Optional: not every viewport can. */
  sequence?(doc: ViewDocument): ShotSequence;
  getCamera(doc?: ViewDocument): CameraPose;
  setCamera(pose: Partial<CameraPose>, doc?: ViewDocument): void;
  setView(preset: ViewPreset, doc?: ViewDocument): void;
  /** Frame the given objects; an empty array frames everything. */
  frame(ids: readonly string[], doc?: ViewDocument): void;
}

/** `json` is a Minecraft Java block/item model (Minecraft documents only; see core/minecraft/javaExport.ts). */
export const exportFormats = ['glb', 'gltf', 'obj', 'stl', 'ply', 'usdz', 'json'] as const;
export type ExportFormat = (typeof exportFormats)[number];

/** `tessel` is a project file whose content is merged into the document; `import.file` reads it itself, without the import service. */
export const importFormats = ['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx', 'tessel'] as const;
export type ImportFormat = (typeof importFormats)[number];

/** An exported file: binary formats as base64, text formats as text. OBJ comes with its material library and images. */
export interface ExportResult {
  base64?: string;
  text?: string;
  /** OBJ only: the material library, to be written next to the .obj as `mtlName`. */
  mtl?: string;
  mtlName?: string;
  /** OBJ only: the texture images the .mtl refers to, to be written next to it. */
  files?: { name: string; base64: string }[];
}

/** Implemented by src/io, registered at startup. */
export interface ExportService {
  /**
   * Writes the visible objects (limited to `ids` if given) in the given format. `name` is the file name
   * without extension, used where a format refers to its side files (OBJ: .mtl and image names).
   */
  export(state: DocState, opts: { format: ExportFormat; ids?: readonly string[]; name?: string }): Promise<ExportResult>;
}

/** What an importer read from a file: plain data that `import.file` adds to the document. Indices refer to the arrays here. */
export interface ImportedScene {
  objects: {
    name: string;
    mesh: PolyMesh;
    transform: Transform;
    smooth: boolean;
    /** Index into `materials`, or null. */
    material: number | null;
    /** Index into `groups`, or null at top level. */
    group: number | null;
    /** Default: visible. */
    visible?: boolean;
    /** Default: none. A boolean modifier's `targetId` names the `key` of another object in `objects`. */
    modifiers?: readonly Modifier[];
    /** What boolean modifiers of this scene call this object (its id in the source project). */
    key?: string;
  }[];
  /** Parents come before their children. */
  groups: { name: string; parent: number | null }[];
  /** True: groups without objects are added too (a merged project). Default: only groups that hold objects. */
  keepEmptyGroups?: boolean;
  /**
   * `nameOnly`: the file names the material but its values are unknown (OBJ without its .mtl); such a
   * material stands for an existing material of the same name whatever that one's values are.
   */
  materials: (Omit<Material, 'id' | 'maps'> & { maps: Partial<Record<TextureSlot, number>>; nameOnly?: boolean })[];
  textures: Omit<Texture, 'id'>[];
  /** Things the file had that were not imported, in English. */
  warnings: string[];
}

/** Implemented by src/io, registered at startup. */
export interface ImportService {
  /** Parses a file. Throws an Error with a clear English message if it cannot be read. */
  import(file: { format: Exclude<ImportFormat, 'tessel'>; name: string; base64?: string; text?: string }): Promise<ImportedScene>;
}

/** One point of a brush stroke: texture coordinates (v up, 0..1) and optional pen pressure (0..1, default 1). */
export type StrokePoint = readonly [u: number, v: number, pressure?: number];
/** Stroke points as functions take them: `StrokePoint[]` and plain `number[][]` (as parsed from JSON) both fit. */
export type StrokePoints = readonly (readonly (number | undefined)[])[];

/** The brush of `paint.stroke` (see the command for the exact meaning of each value). */
export interface PaintBrush {
  /** #rrggbb (sRGB). Ignored when erasing. */
  readonly color: string;
  /** Diameter in texture pixels at pressure 1. */
  readonly size: number;
  /** 0..1, applied to the stroke as a whole. */
  readonly opacity: number;
  /** 1 = hard edge, 0 = soft from the centre. */
  readonly hardness: number;
  /** Stamp distance as a fraction of the diameter. */
  readonly spacing: number;
  /** Remove alpha instead of painting. */
  readonly erase: boolean;
}

/**
 * Pixel work for the paint commands (core itself never touches pixels). Implemented by src/imaging,
 * registered at startup. Every PNG is base64 without a data: prefix, 8-bit RGBA, not premultiplied.
 * All methods throw an Error with a clear English message when an image cannot be read or is too large.
 */
export interface ImagingService {
  /** A PNG of the given size: one opaque colour (#rrggbb), or fully transparent for null. */
  blank(width: number, height: number, color: string | null): Promise<string>;
  /** The texture's image as a PNG of exactly `texture.width` x `texture.height` (returns `texture.data` itself if it already is one). */
  baseLayer(texture: Texture): Promise<string>;
  /**
   * Paints the stroke into one layer of a layered texture. `flattened` is the same string as `layer` when the two images are identical.
   * `breaks`: indices into `points` at which a new polyline of the same stroke starts (not connected to the point before).
   */
  stroke(texture: Texture, layerId: string, brush: PaintBrush, points: StrokePoints, breaks?: readonly number[]): Promise<{ layer: string; flattened: string }>;
  /** Fills one layer with the colour at `opacity` (1 replaces every pixel). */
  fill(texture: Texture, layerId: string, color: string, opacity: number): Promise<{ layer: string; flattened: string }>;
  /** The visible layers (bottom first) composited onto transparency. */
  flatten(width: number, height: number, layers: readonly PaintLayer[]): Promise<string>;
  /** `upper` (with its opacity and blend mode) composited onto the pixels of `lower`. */
  mergeDown(width: number, height: number, lower: PaintLayer, upper: PaintLayer): Promise<string>;
  /** True if every pixel of the texture inside the rectangle (texture pixels, y down) is fully transparent. */
  regionTransparent?(texture: Texture, rect: { x: number; y: number; width: number; height: number }): Promise<boolean>;
  /** Tangent-space normal map (OpenGL convention) from the image's luminance as height. */
  normalFromHeight(texture: Texture, strength: number, invert: boolean): Promise<string>;
  /**
   * A pixel-art edit (core/pixelOps.ts) of one layer, or with `layerId` null of the image of a texture without
   * layers (then `layer` and `flattened` are the same new PNG). `changed` is false when no pixel changed (the
   * strings are then the old ones).
   */
  pixelEdit(texture: Texture, layerId: string | null, op: PixelOp): Promise<{ layer: string; flattened: string; changed: boolean }>;
  /** The same transform applied to the image and every layer; the size may change. `layers` follows texture.layers. */
  transformTexture(texture: Texture, transform: TextureTransform): Promise<{ data: string; width: number; height: number; layers?: string[] }>;
}

/** What a bake computes; see the bake.* commands for the meaning of the fields. */
export type BakeRequest =
  | { type: 'normal'; targetId: string; sourceIds: readonly string[]; size: number; maxDistance?: number }
  | { type: 'ao'; targetId: string; includeIds: readonly string[]; size: number; samples: number; distance?: number };

export interface BakeOutput {
  /** The baked image as a PNG of `size` x `size` pixels, base64 without a data: prefix. */
  data: string;
  /** Normal: share (0..1) of the target's texels that found a source surface. Ambient occlusion: 1. */
  coverage: number;
  /** The ray length that was used (the request's, or the default derived from the geometry). */
  distance: number;
}

/** Implemented by src/bake (in a worker), registered at startup. */
export interface BakeService {
  /** Bakes from the evaluated meshes of `state`. Rejects with a clear English message, also when the bake is cancelled. */
  bake(state: DocState, request: BakeRequest): Promise<BakeOutput>;
}

export const fontStyles = ['regular', 'bold', 'italic', 'bold-italic'] as const;

/** One available style of an installed font family. */
export interface FontStyle {
  /** bold = weight 600 and above. */
  style: (typeof fontStyles)[number];
  /** 100 (thin) to 900 (black); 400 is regular, 700 bold. */
  weight: number;
  italic: boolean;
}

export interface FontFamily {
  family: string;
  styles: FontStyle[];
  monospaced: boolean;
}

/**
 * One closed contour of a glyph in font units, y up. `ops` has one letter per segment and `coords` its
 * numbers: `M` x y (start), `L` x y (line), `Q` cx cy x y (quadratic Bezier), `C` c1x c1y c2x c2y x y (cubic Bezier).
 */
export interface FontContour {
  ops: string;
  coords: number[];
}

/** What a font has for the characters of a text. Lengths are in font units. */
export interface FontOutline {
  /** The family and style that were used (the closest style the family has). */
  family: string;
  style: FontStyle;
  unitsPerEm: number;
  /** Height of capital letters. */
  capHeight: number;
  ascender: number;
  /** Negative: below the baseline. */
  descender: number;
  lineGap: number;
  /** Every different character of the text the font has a glyph for. `contours` is empty for blanks. */
  glyphs: { char: string; advance: number; contours: FontContour[] }[];
  /** Characters of the text the font has no glyph for. */
  missing: string[];
  /** Added to the advance of `left` when `right` follows it directly; usually negative. */
  kerning: { left: string; right: string; value: number }[];
}

/** The fonts installed on the computer. Implemented by src/bridge/fonts.ts; only present in the desktop app. */
export interface FontService {
  /** All installed families, sorted by name. */
  list(): Promise<FontFamily[]>;
  /** Rejects with a clear English message if the family is not installed or the font cannot be read. */
  outline(request: { family: string; bold?: boolean; italic?: boolean; text: string }): Promise<FontOutline>;
}

export interface Services {
  viewport: ViewportService | null;
  exporter: ExportService | null;
  importer?: ImportService | null;
  imaging?: ImagingService | null;
  baker?: BakeService | null;
  fonts?: FontService | null;
  renderer?: RenderService | null;
  video?: VideoService | null;
  /** Vanilla Minecraft assets from the user's install (src/mcassets). */
  minecraftAssets?: MinecraftAssetsService | null;
  /** Model files on disk and parent model lookup (src/bridge/javaModels.ts). */
  modelFiles?: ModelFileService | null;
  /** Texture library files of projects, library folders and vanilla (src/texlib). */
  textureLibrary?: TextureLibraryService | null;
  /** The activity list of long-running work (src/app/jobs.ts). */
  jobs?: JobService | null;
  /** Version and update checks (src/app/updater.ts); only in the desktop app. */
  updater?: UpdateService | null;
  /** Agent tools: contact sheets, files, scripts, app info (src/agentTools; core/agent/service.ts). */
  agent?: AgentToolsService | null;
  /** Files, overlay painting and audio mixing for episodes and storyboards (src/studio). */
  studio?: StudioService | null;
  /** Reads asset (.tessel) files from disk (src/bridge/assets.ts; fakes in tests). */
  assetFiles?: AssetFileService | null;
  /** Writes extra render outputs (depth / id image sequences) to disk; only in the desktop app. */
  outputFiles?: OutputFileService | null;
}

/** Writes files the editor produces besides its documents, e.g. the frames of a depth sequence. */
export interface OutputFileService {
  /** Writes base64 bytes to an absolute path, creating missing folders; replaces an existing file. */
  write(path: string, base64: string): Promise<void>;
}

/** Disk access for linked assets (core/assets). */
export interface AssetFileService {
  /** The text of a .tessel file. Rejects with a clear English message if it cannot be read. */
  read(path: string): Promise<string>;
}
