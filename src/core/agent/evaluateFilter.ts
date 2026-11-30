// anim.evaluate filters (`where: { visible }`, `inside`): which objects of a sample are reported. DOM-free.
import { z } from 'zod';
import { objectWorldBounds } from '../bounds';
import type { DocState } from '../types';
import { boundsInRegion, regionModes, regionSchema, REGION_HINT } from './query';

export const evaluateFilterParams = {
  where: z
    .object({ visible: z.boolean().optional().describe('Only objects that are visible (true) / hidden (false) at that frame.') })
    .optional()
    .describe('Filter of the reported objects, applied per frame.'),
  inside: regionSchema.optional().describe('Only objects in this region at that frame (by their world bounding box, see "insideMode").'),
  insideMode: z.enum(regionModes).default('center'),
};

export const EVALUATE_FILTER_HINT =
  'FILTERS: "where": { visible: true } reports only objects that are visible at that frame (false: only hidden ones); "inside" reports only objects in a region at that frame. ' +
  REGION_HINT.replace('"mode"', '"insideMode"') +
  ' Filters apply per frame, so the samples can list different objects; total still counts all targets.';

/** A per-sample predicate for the filter params (always true when none is given). */
export function evaluateFilter(p: { where?: { visible?: boolean }; inside?: z.infer<typeof regionSchema>; insideMode?: (typeof regionModes)[number] }): (at: DocState, id: string) => boolean {
  const visible = p.where?.visible;
  const inside = p.inside;
  if (visible === undefined && !inside) return () => true;
  return (at, id) => {
    if (visible !== undefined && at.objects[id].visible !== visible) return false;
    if (inside) {
      const bounds = objectWorldBounds(at, id);
      if (!bounds || !boundsInRegion(bounds, inside, p.insideMode ?? 'center')) return false;
    }
    return true;
  };
}
