// Texture variables of a Minecraft Java model, as the importer and the parent chain read them.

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
