// Root motion of a clip with `rootMotion: 'remove'`: the horizontal movement (X and Z) of the root object since frame 0 is
// taken out of its translation channel, so the node stays where it is at frame 0 while height (Y) is as animated. What was
// taken out is returned for `extras.tessel.rootMotion` of the glTF animation, so an engine can read it on its own.
// Only knows one channel: the caller (gltfAnimation.ts) finds the channel of the root node. Pure.

/** The numbers of a translation channel as `writeAnimation` collects them. */
export interface TranslationChannel {
  /** Frames (not seconds), increasing. */
  frames: number[];
  /** Flat; three numbers per key, or nine (in tangent, value, out tangent) for CUBICSPLINE. */
  values: number[];
  interpolation: 'LINEAR' | 'STEP' | 'CUBICSPLINE';
}

/** What was taken out: per key of the channel the movement in X and Z since the first key (which holds before it). */
export interface RemovedMotion {
  frames: number[];
  /** `[x, z]` per key; the part of the animated position that is no longer in the channel. */
  offsets: [number, number][];
}

/**
 * Makes X and Z of a translation channel constant (the value at frame 0, which is the first key: it holds before itself)
 * and returns the movement that was removed. Tangents of CUBICSPLINE in X and Z become 0. Y is not touched.
 */
export function removeHorizontalMotion(channel: TranslationChannel): RemovedMotion {
  const cubic = channel.interpolation === 'CUBICSPLINE';
  const stride = cubic ? 9 : 3;
  /** Index of X of the value of a key. */
  const at = (key: number) => key * stride + (cubic ? 3 : 0);
  const offsets: [number, number][] = [];
  const x0 = channel.values[at(0)];
  const z0 = channel.values[at(0) + 2];
  for (let key = 0; key < channel.frames.length; key++) {
    const i = at(key);
    offsets.push([channel.values[i] - x0, channel.values[i + 2] - z0]);
    channel.values[i] = x0;
    channel.values[i + 2] = z0;
    if (cubic) for (const tangent of [i - 3, i + 3]) channel.values[tangent] = channel.values[tangent + 2] = 0;
  }
  return { frames: [...channel.frames], offsets };
}
