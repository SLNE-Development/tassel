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
