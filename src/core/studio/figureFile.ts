// The figure rigs of a document in a .tessel file.
import { z } from 'zod';
import type { DocState } from '../types';
import { figureSchema } from './schema';
import type { FigureRig } from './types';

/** The figures as written into a .tessel file; documents without figures leave the key out. */
export function figuresToProject(state: DocState): { figures?: FigureRig[] } {
  return state.figures && Object.keys(state.figures).length > 0 ? { figures: Object.values(state.figures) } : {};
}

/**
 * The figures read from a .tessel file. Figures whose parts are not all objects of the file lose those parts.
 * Throws an Error with a clear message on invalid data.
 */
export function figuresFromProject(raw: unknown, objectIds: ReadonlySet<string>): Pick<DocState, 'figures'> {
  if (raw === undefined) return {};
  const parsed = z.array(figureSchema).safeParse(raw);
  if (!parsed.success) throw new Error(`Not a valid Tessel file: ${parsed.error.issues[0]?.path.join('.')}: ${parsed.error.issues[0]?.message}`);
  const figures: Record<string, FigureRig> = {};
  for (const figure of parsed.data) {
    const parts = Object.fromEntries(Object.entries(figure.parts).filter(([, part]) => objectIds.has(part.objectId)));
    if (Object.keys(parts).length > 0) figures[figure.id] = { ...figure, parts };
  }
  return Object.keys(figures).length > 0 ? { figures } : {};
}
