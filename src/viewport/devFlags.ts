/**
 * Developer switches read from the URL of a dev build (`npm run dev`, `?name` or `?name=value`). They do not exist in a
 * production build, where every function here returns its off value, and they are not documented for users.
 */
function param(name: string): string | null {
  if (!import.meta.env.DEV || typeof location === 'undefined') return null;
  return new URLSearchParams(location.search).get(name);
}

/** How normal-mapped objects get their tangent frame (issue 165). */
export type TangentsMode = 'off' | 'three' | 'node';

/**
 * `?tangents`: geometry of normal-mapped materials gets a `tangent` attribute and the normal map reads it through our
 * node (tangentSpace.ts). `?tangents=three`: the attribute too, but three's own frame (wrong for rotated instances and
 * mirrored objects; to see what the node fixes). Otherwise nothing changes: no attribute, three's derivative frame.
 */
export function tangentsMode(): TangentsMode {
  const value = param('tangents');
  return value === null ? 'off' : value === 'three' ? 'three' : 'node';
}

/** `?webgl2`: the renderer starts on its WebGL 2 backend even where WebGPU exists (to look at both backends). */
export function forceWebGL(): boolean {
  return param('webgl2') !== null;
}
