// The reference part of app.validate_commands (core/commands/validate.ts), kept here to keep that file small.
import { z } from 'zod';
import { activeDoc, own } from '../state';
import type { CommandContext } from '../commands/registry';
import { checkReferences } from './validateRefs';

export const referenceCheckParams = {
  references: z
    .enum(['check', 'off'])
    .default('check')
    .describe('"check" (default): also check object / group / material references (see the description); "off": schemas only.'),
  documentId: z.string().optional().describe('Optional: the document the commands will run in, for the reference checks (a batch passes its own documentId); default: the active one. A command\'s own params.documentId wins.'),
};

export const REFERENCES_HINT =
  'With references "check" (the default) it ALSO checks references: every object, group and material reference (ids, objectId, targetId, groupId, materialId, items[].id, ... - ids, exact names or glob patterns) must match something in the document - as it is now, plus everything earlier commands in the list create by name (scene_add_mesh / scene_add_meshes / scene_add_primitive ... with "name", group_create, material_create, group_sync). ' +
  'A reference that matches nothing is an error (a glob that matches nothing too), because the real call would fail there; after a command that creates things under names that cannot be known in advance (imports, duplicates, scripts, objects without a name) it is only reported under "warnings" [{ index, message }]. ' +
  'Values that are batch references ("$label...", or the placeholder "reference" batch validateOnly puts in their place) are skipped. Deletions earlier in the list are not taken into account.';

/**
 * Adds the certain reference problems to `errors` (unless the entry has an error already) and returns the
 * uncertain ones as warnings.
 */
export function referenceProblems(
  ctx: CommandContext,
  p: { references: 'check' | 'off'; documentId?: string },
  commands: readonly { command: string; params: unknown }[],
  errors: { index: number; message: string }[],
): { index: number; message: string }[] {
  if (p.references === 'off' || commands.length === 0) return [];
  const app = ctx.get();
  const fallback = p.documentId ?? app.activeDocId;
  const problems = checkReferences(commands, (documentId) => {
    const doc = own(app.docs, documentId ?? fallback) ?? (documentId === undefined && p.documentId === undefined ? activeDoc(app) : undefined);
    return doc ? doc.state : null;
  });
  const failed = new Set(errors.map((e) => e.index));
  const warnings: { index: number; message: string }[] = [];
  for (const problem of problems) {
    if (failed.has(problem.index)) continue;
    if (problem.certain) {
      errors.push({ index: problem.index, message: problem.message });
      failed.add(problem.index);
    } else {
      warnings.push({ index: problem.index, message: problem.message });
    }
  }
  errors.sort((a, b) => a.index - b.index);
  return warnings;
}
