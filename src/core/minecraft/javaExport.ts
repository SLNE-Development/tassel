// Minecraft Java block/item model JSON: export of a Minecraft document.
//
// Every key the exporter can write is a rule with a `since` / `until` version range (versions.ts). A new
// version that writes something differently adds a rule ending (`until`) at it and one starting (`since`) at
// it; the rules of older versions stay as they are, and golden files pin their output.
import { cuboidFaces } from '../types';
import { shortLinkLocation } from '../textureLibrary';
import type { Cuboid, CuboidFace, CuboidFaceName, DocState, Group, JavaModelSettings, SceneObject, Texture } from '../types';
import { modelBox, uvSize } from './cuboid';
import { exportDisplay } from './display';
import { tidy } from './space';
import { textureNames, variableTexture } from './textures';
import { toMinecraftRotation } from './transforms';
import { inRange, type Ranged } from './versions';

type Json = Record<string, unknown>;

/** What the rules of an element get. */
interface ElementInput {
  readonly obj: SceneObject & { cuboid: Cuboid };
  readonly state: DocState;
  readonly java: JavaModelSettings;
}

interface Rule<I> extends Ranged {
  readonly key: string;
  /** The value to write, or undefined to leave the key out. */
  write(input: I): unknown;
}

/** The texture variable as faces refer to it. */
function textureVar(state: DocState, { texture: id, variable }: CuboidFace): string {
  if (variable !== undefined) {
    const names = textureNames(state.textures, state.java?.particle);
    if (id === null || variableTexture(names, state.java?.textureRefs ?? {}, variable) === id) return `#${variable}`;
  }
  const texture = id === null ? undefined : (Object.hasOwn(state.textures, id) ? state.textures[id] : undefined);
  return texture?.java ? `#${texture.java.key}` : '#missing';
}

/** `namespace:folder/name`; the namespace is left out when it is `minecraft`. */
export function textureLocation(texture: Texture): string {
  // A linked texture is exported by the location of its library file.
  if (texture.link) return shortLinkLocation(texture.link);
  const ref = texture.java ?? { namespace: 'minecraft', folder: 'block', key: '' };
  const path = ref.folder ? `${ref.folder.replace(/\/+$/, '')}/${texture.name}` : texture.name;
  return ref.namespace && ref.namespace !== 'minecraft' ? `${ref.namespace}:${path}` : path;
}

/** A "textures" entry: the location, or the object form the imported file had. */
function textureJson(texture: Texture): string | Json {
  const sprite = textureLocation(texture);
  return texture.java?.extra ? { sprite, ...texture.java.extra } : sprite;
}

const r = (n: number) => tidy(n);

function faceJson(face: CuboidFace, state: DocState, java: JavaModelSettings): Json {
  const [w, h] = uvSize({ java });
  const out: Json = { uv: [r((face.uv[0] * 16) / w), r((face.uv[1] * 16) / h), r((face.uv[2] * 16) / w), r((face.uv[3] * 16) / h)] };
  if (face.rotation !== 0) out.rotation = face.rotation;
  out.texture = textureVar(state, face);
  if (face.cullface) out.cullface = face.cullface;
  if (face.tintIndex !== null) out.tintindex = face.tintIndex;
  return out;
}

/** An element's "from" or "to": the box with inflate, the corners swapped back on the axes the file had them so. */
function corner({ cuboid, ...obj }: ElementInput['obj'], end: 'from' | 'to'): number[] {
  const box = modelBox({ ...obj, cuboid });
  const lo = box.from.map((v) => r(v - cuboid.inflate));
  const hi = box.to.map((v) => r(v + cuboid.inflate));
  return lo.map((v, i) => ((end === 'from') !== (cuboid.swapped?.[i] ?? false) ? v : hi[i]));
}

const elementRules: readonly Rule<ElementInput>[] = [
  { key: 'name', since: '26.3', write: ({ obj }) => (obj.name === 'cube' ? undefined : obj.name) },
  { key: 'from', since: '26.3', write: ({ obj }) => corner(obj, 'from') },
  { key: 'to', since: '26.3', write: ({ obj }) => corner(obj, 'to') },
  { key: 'light_emission', since: '26.3', write: ({ obj }) => (obj.cuboid.lightEmission > 0 ? obj.cuboid.lightEmission : undefined) },
  {
    // 26.3 has no "shade": an element without side shading is shaded as if every face pointed up.
    key: 'shade_direction_override',
    since: '26.3',
    write: ({ obj }) => obj.cuboid.shadeDirectionOverride ?? (obj.cuboid.shade ? undefined : 'up'),
  },
  {
    // 26.3: free rotation on all three axes, written as { x, y, z, origin } (+ rescale).
    key: 'rotation',
    since: '26.3',
    write: ({ obj }) => {
      const [x, y, z] = toMinecraftRotation(obj.transform.rotation);
      if (x === 0 && y === 0 && z === 0 && !obj.cuboid.rescale) return undefined;
      return { x: r(x), y: r(y), z: r(z), origin: modelBox(obj).origin, ...(obj.cuboid.rescale ? { rescale: true } : {}) };
    },
  },
  {
    key: 'faces',
    since: '26.3',
    write: ({ obj, state, java }) => {
      const faces: Json = {};
      for (const name of cuboidFaces) if (obj.cuboid.faces[name].enabled) faces[name] = faceJson(obj.cuboid.faces[name], state, java);
      return faces;
    },
  },
];

interface RootInput {
  readonly state: DocState;
  readonly java: JavaModelSettings;
  readonly elements: readonly Json[];
  readonly groups: readonly unknown[] | null;
}

const rootRules: readonly Rule<RootInput>[] = [
  { key: 'credit', since: '26.3', write: ({ java }) => java.credit || undefined },
  { key: 'parent', since: '26.3', write: ({ java }) => java.parent || undefined },
  // true is the default and only written when the imported file had it (it then overrides the parent's).
  { key: 'ambientocclusion', since: '26.3', write: ({ java }) => (!java.ambientOcclusion ? false : java.extra?.ambientocclusion === true ? true : undefined) },
  {
    key: 'texture_size',
    since: '26.3',
    // The default is only written when the imported file had the key; the value is always the current one.
    write: ({ java }) => (java.textureSize[0] === 16 && java.textureSize[1] === 16 && !java.extra?.texture_size ? undefined : [...java.textureSize]),
  },
  {
    key: 'textures',
    since: '26.3',
    write: ({ state, java }) => {
      const textures = javaTextures(state);
      const refs = Object.entries(java.textureRefs ?? {});
      if (textures.length === 0 && java.particle === null && refs.length === 0) return undefined;
      // A Map, not an object: a variable called "__proto__" is a key like any other here.
      const out = new Map<string, unknown>();
      // Every variable of a texture is written with its location, so that a child model can override each alone.
      const variables = textures.flatMap((t) => [t.java!.key, ...(t.java!.aliases ?? [])].map((name) => [name, t] as const));
      for (const [name, texture] of variables.sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))) out.set(name, textureJson(texture));
      const particle = java.particle !== null && Object.hasOwn(state.textures, java.particle) ? state.textures[java.particle] : undefined;
      if (particle) out.set('particle', textureJson(particle));
      // References to other variables, of this model or of a parent ("particle": "#all").
      for (const [key, value] of refs) if (key === 'particle' || !out.has(key)) out.set(key, value);
      return out.size > 0 ? Object.fromEntries(out) : undefined;
    },
  },
  { key: 'elements', since: '26.3', write: ({ elements }) => (elements.length > 0 ? elements : undefined) },
  { key: 'gui_light', since: '26.3', write: ({ java }) => java.guiLight ?? undefined },
  // Only slots and parts that differ from the default; unknown slots and fields as they were imported.
  { key: 'display', since: '26.3', write: ({ java }) => exportDisplay(java) },
  { key: 'groups', since: '26.3', write: ({ groups }) => groups ?? undefined },
];

/** Textures of the document that have a resource location. */
function javaTextures(state: DocState): Texture[] {
  return Object.values(state.textures).filter((t) => t.java);
}

function exportable(obj: SceneObject): obj is SceneObject & { cuboid: Cuboid } {
  return !!obj.cuboid && obj.cuboid.export && cuboidFaces.some((f: CuboidFaceName) => obj.cuboid!.faces[f].enabled);
}

/**
 * Elements in document order (so that a model read and written again keeps its element order) and the group
 * tree, whose children are per level the nested groups and then the indices of the group's elements.
 */
function walkOutliner(state: DocState, ids: ReadonlySet<string> | null) {
  const order = state.order.map((id) => state.objects[id]).filter((o) => exportable(o) && (!ids || ids.has(o.id))) as (SceneObject & {
    cuboid: Cuboid;
  })[];
  const childGroups = (parent: string | null) => state.groupOrder.map((id) => state.groups[id]).filter((g) => g.parentId === parent);
  const walk = (parent: string | null): unknown[] => [
    ...childGroups(parent).map((group) => groupJson(group, walk(group.id))),
    ...order.flatMap((obj, index) => (obj.groupId === parent ? [index] : [])),
  ];
  return { order, tree: walk(null) };
}

function groupJson(group: Group, children: unknown[]): Json {
  return { name: group.name, origin: group.pivot ?? [8, 8, 8], color: 0, children };
}

/** The document as a model JSON object (keys in the order Minecraft's own models and Blockbench use). */
export function javaModelObject(state: DocState, opts: { ids?: readonly string[] } = {}): Json {
  const java = state.java;
  if (!java) throw new Error('The document is not a Minecraft Java model');
  const { order, tree } = walkOutliner(state, opts.ids ? new Set(opts.ids) : null);
  const elements = order.map((obj) => {
    const out: Json = {};
    for (const rule of elementRules) {
      if (!inRange(rule, java.version)) continue;
      const value = rule.write({ obj, state, java });
      if (value !== undefined) out[rule.key] = value;
    }
    return out;
  });
  const groups = Object.keys(state.groups).length > 0 ? tree : null;
  const model: Json = {};
  for (const rule of rootRules) {
    if (!inRange(rule, java.version)) continue;
    const value = rule.write({ state, java, elements, groups });
    if (value !== undefined) model[rule.key] = value;
  }
  // Keys of an imported model that Tessel does not know go back out unchanged.
  for (const [key, value] of Object.entries(java.extra ?? {})) if (!Object.hasOwn(model, key)) model[key] = value;
  return model;
}

/**
 * Model JSON text: tab-indented like Blockbench, except that number arrays (from, to, uv, origin, ...)
 * stay on one line. Ends with a newline.
 */
export function exportJavaModel(state: DocState, opts: { ids?: readonly string[] } = {}): string {
  return `${stringify(javaModelObject(state, opts), '')}\n`;
}

function stringify(value: unknown, indent: string): string {
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v === 'number')) return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
    if (value.length === 0) return '[]';
    const inner = indent + '\t';
    return `[\n${value.map((v) => inner + stringify(v, inner)).join(',\n')}\n${indent}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    const inner = indent + '\t';
    return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${stringify(v, inner)}`).join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
