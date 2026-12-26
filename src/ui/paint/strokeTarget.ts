/**
 * What a brush stroke paints on. The paint session has two: the pixels of a texture (points are UVs) and the vertices of a
 * skinned mesh (points are positions on its rest surface, `weightTarget.ts`). Both take a stroke the same way: it begins
 * on pointer down, gets points as the pointer moves (and breaks where the surface is left), and ends as ONE command and
 * one undo step.
 */
export interface StrokeTarget<Point, Brush> {
  /** Starts a stroke; false when there is nothing to paint on. Nothing changes until its first point. */
  begin(brush: Brush): boolean;
  add(points: readonly Point[]): void;
  /** The points that follow are not connected to those before. */
  split(): void;
  /** Commits the stroke. */
  end(): void;
  /** True while a stroke is painted or committed. */
  readonly painting: boolean;
}
