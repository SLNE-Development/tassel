// Tells the user what a file lost when it was read: saving such a document removes that data for good, whoever
// opened it (the UI, an AI client over MCP, a script), so the commands that read files report it here.
import { describeDropped, type DroppedData } from './removedFeatures';
import type { DroppedNotice, Services } from './types';

/**
 * Shows the notice (if the UI registered one) and returns the `warnings` for the command result, nothing when
 * the file lost nothing. Call it once the command has succeeded; a notice that fails never fails the command.
 */
export function reportDropped(services: Services, dropped: readonly DroppedData[], source: Omit<DroppedNotice, 'dropped'>): { warnings?: string[] } {
  if (dropped.length === 0) return {};
  try {
    services.notices?.droppedData({ dropped, ...source });
  } catch (error) {
    console.warn('Could not show what was dropped from a file', error);
  }
  return { warnings: dropped.map(describeDropped) };
}
