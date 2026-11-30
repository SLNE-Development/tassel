// Studio documents as DocStates: creating them, and reading / writing their part of a .tessel file.
import { emptyDocState } from '../state';
import type { DocState } from '../types';
import { newEpisode, readEpisode, readSeriesFormat } from './episode';
import { figureSchema, storyboardSchema } from './schema';
import { defaultSeriesFormat } from './styles';
import type { Episode, FigureRig, SeriesFormat, Storyboard, StudioFormat } from './types';
import { z } from 'zod';

export function episodeDocState(episode: Episode = newEpisode()): DocState {
  return { ...emptyDocState, format: 'episode', episode };
}

export function seriesDocState(series: SeriesFormat = defaultSeriesFormat()): DocState {
  return { ...emptyDocState, format: 'series', series };
}

export function storyboardDocState(storyboard: Storyboard = { episode: newEpisode(), frames: [], status: 'draft' }): DocState {
  return { ...emptyDocState, format: 'storyboard', storyboard };
}

/** The empty state of a new studio document of this format. */
export function studioDocState(format: StudioFormat, name = 'Format'): DocState {
  if (format === 'episode') return episodeDocState();
  if (format === 'series') return seriesDocState(defaultSeriesFormat(name));
  return storyboardDocState();
}

/** Reads a storyboard as stored; its episode is read like an episode. */
export function readStoryboard(raw: unknown): Storyboard {
  const parsed = storyboardSchema.parse(raw ?? {});
  return { episode: readEpisode(parsed.episode), frames: parsed.frames.map((f) => ({ ...f, comments: readEpisode({ comments: f.comments }).comments })), status: parsed.status };
}

/** The studio keys of a .tessel file (all optional; old files have none). */
export const studioProjectFields = {
  episode: z.unknown().optional(),
  series: z.unknown().optional(),
  storyboard: z.unknown().optional(),
  figures: z.unknown().optional(),
};

/** The studio part of a document as written into a .tessel file. */
export function studioToProject(state: DocState): Record<string, unknown> {
  return {
    ...(state.episode ? { episode: state.episode } : {}),
    ...(state.series ? { series: state.series } : {}),
    ...(state.storyboard ? { storyboard: state.storyboard } : {}),
    ...(state.figures && Object.keys(state.figures).length > 0 ? { figures: Object.values(state.figures) } : {}),
  };
}

/**
 * The studio part of a DocState read from a .tessel file. Figures whose parts are not all objects of the file
 * lose those parts. Throws an Error with a clear message on invalid data.
 */
export function studioFromProject(
  raw: { episode?: unknown; series?: unknown; storyboard?: unknown; figures?: unknown },
  format: string,
  objectIds: ReadonlySet<string>,
): Partial<DocState> {
  const out: { -readonly [K in keyof DocState]?: DocState[K] } = {};
  try {
    if (format === 'episode') out.episode = readEpisode(raw.episode ?? {});
    if (format === 'series') out.series = readSeriesFormat(raw.series ?? {});
    if (format === 'storyboard') out.storyboard = readStoryboard(raw.storyboard ?? {});
    if (raw.figures !== undefined) {
      const figures: Record<string, FigureRig> = {};
      for (const figure of z.array(figureSchema).parse(raw.figures)) {
        const parts = Object.fromEntries(Object.entries(figure.parts).filter(([, part]) => objectIds.has(part.objectId)));
        if (Object.keys(parts).length > 0) figures[figure.id] = { ...figure, parts };
      }
      if (Object.keys(figures).length > 0) out.figures = figures;
    }
  } catch (error) {
    const message = error instanceof z.ZodError ? `${error.issues[0]?.path.join('.')}: ${error.issues[0]?.message}` : error instanceof Error ? error.message : String(error);
    throw new Error(`Not a valid Tessel file: ${message}`);
  }
  return out;
}
