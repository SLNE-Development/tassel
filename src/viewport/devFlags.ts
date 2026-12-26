/**
 * Developer switches read from the URL of a dev build (`npm run dev`, `?name` or `?name=value`). They do not exist in a
 * production build, and call sites guard them with `import.meta.env.DEV &&`, so that a production build does not even
 * contain the parsing. They are not documented for users.
 */
function param(name: string): string | null {
  if (!import.meta.env.DEV || typeof location === 'undefined') return null;
  return new URLSearchParams(location.search).get(name);
}

/** What `?tangents=` can ask for instead of the default: MikkTSpace tangents read through our node (issue 165). */
export type TangentsOverride = 'off' | 'three';

/**
 * `?tangents=off`: no tangent attribute, three's derivative frame (how the viewport drew normal maps before MikkTSpace;
 * to compare). `?tangents=three`: the attribute, but three's own frame, which is wrong for mirrored objects and
 * instances (to see what our node fixes). Anything else, and every production build: the default, tangents and our node.
 */
export function tangentsOverride(): TangentsOverride | null {
  const value = param('tangents');
  return value === 'off' || value === 'three' ? value : null;
}

/** `?webgl2`: the renderer starts on its WebGL 2 backend even where WebGPU exists (to look at both backends). */
export function forceWebGL(): boolean {
  return param('webgl2') !== null;
}
