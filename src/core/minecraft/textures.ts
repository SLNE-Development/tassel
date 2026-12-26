// Texture variables of a Minecraft Java model, as the importer, the parent chain and the document know them.
import { cuboidFaces } from '../types';
import type { DocState, JavaModelSettings, Texture } from '../types';

/** `record[key] = value` that also works for a variable called "__proto__" (a plain assignment would set the prototype). */
export function setVariable<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Follows `#var` references; returns the final value, or the last `#var` if the chain leads nowhere. */
export function followVariable(textures: Readonly<Record<string, string>>, value: string): string {
  let current = value;
  const seen = new Set<string>();
  while (current.startsWith('#')) {
    const name = current.slice(1);
    if (seen.has(name) || !Object.hasOwn(textures, name)) return current;
    seen.add(name);
    current = textures[name];
  }
  return current;
}

/**
 * Texture id by every name it has: its variable, its aliases, and "particle" for the particle texture. Variables
 * win over aliases.
 */
export function textureNames(textures: Readonly<Record<string, Texture>>, particle: string | null = null): Map<string, string> {
  const out = new Map<string, string>();
  const all = Object.values(textures);
  for (const t of all) if (t.java) out.set(t.java.key, t.id);
  for (const t of all) for (const alias of t.java?.aliases ?? []) if (!out.has(alias)) out.set(alias, t.id);
  if (particle !== null && Object.hasOwn(textures, particle)) out.set('particle', particle);
  return out;
}

/**
 * Every variable that textures, references and faces of a Minecraft document or its shown parent use, defined or
 * not. A name chosen automatically must be none of them, or what waits for it would show the new texture.
 */
export function usedVariables(state: Pick<DocState, 'textures' | 'objects' | 'java'>): Set<string> {
  const used = new Set(['particle', 'missing', ...textureNames(state.textures).keys()]);
  for (const [name, value] of Object.entries(state.java?.textureRefs ?? {})) used.add(name).add(value.replace(/^#/, ''));
  for (const object of Object.values(state.objects)) {
    for (const face of Object.values(object.cuboid?.faces ?? {})) if (face.variable !== undefined) used.add(face.variable);
  }
  const inherited = state.java?.inherited;
  for (const [name, value] of Object.entries(inherited?.textures ?? {})) {
    used.add(name);
    if (value.startsWith('#')) used.add(value.slice(1));
  }
  // The parent's elements are the JSON of its file.
  for (const element of (inherited?.elements ?? []) as readonly { faces?: Record<string, { texture?: unknown } | null> }[]) {
    for (const face of cuboidFaces) {
      const texture = element?.faces?.[face]?.texture;
      if (typeof texture === 'string') used.add(texture.replace(/^#/, ''));
    }
  }
  return used;
}

/** The names a variable goes through by the references of `refs`, ending at the first one a texture has. */
export function variablePath(names: ReadonlyMap<string, string>, refs: Readonly<Record<string, string>>, variable: string): string[] {
  const path = [variable];
  let name = variable;
  while (!names.has(name) && Object.hasOwn(refs, name)) {
    name = refs[name].replace(/^#/, '');
    if (path.includes(name)) break;
    path.push(name);
  }
  return path;
}

/** The texture a variable shows, by name or through the references ("#var") of `refs`. */
export function variableTexture(names: ReadonlyMap<string, string>, refs: Readonly<Record<string, string>>, variable: string): string | undefined {
  return names.get(variablePath(names, refs, variable).at(-1)!);
}

/** The particle texture: the one the particle's reference leads to, if it is one, else the one that was set. */
export function particleTexture(textures: Readonly<Record<string, Texture>>, java: Pick<JavaModelSettings, 'particle' | 'textureRefs'>): string | null {
  const ref = java.textureRefs?.particle;
  if (ref !== undefined) return variableTexture(textureNames(textures), java.textureRefs!, ref.replace(/^#/, '')) ?? null;
  return java.particle !== null && Object.hasOwn(textures, java.particle) ? java.particle : null;
}

export interface TextureEntry {
  /** A resource location, or "#name" of another variable. */
  sprite: string;
  /** The other fields of an entry written as an object ({} if it only has a sprite); absent for a plain string. */
  extra?: Record<string, unknown>;
}

/** Reads an entry of "textures": "block/stone" or { "sprite": "block/glass", "force_translucent": true }. */
export function textureEntry(value: unknown): TextureEntry | null {
  if (typeof value === 'string') return { sprite: value };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { sprite, ...extra } = value as Record<string, unknown>;
  return typeof sprite === 'string' ? { sprite, extra } : null;
}
