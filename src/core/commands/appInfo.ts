import { z } from 'zod';
import { defineCommand } from './registry';

export const appInfoCommands = [
  defineCommand({
    id: 'app.version',
    title: 'Version anzeigen',
    description:
      'The running Tessel version and whether a newer one is available: { current, channel ("stable" | "beta"), available: { version, notes, date? } | null, lastCheck, phase, progress? }. check: true looks for updates now (otherwise the result of the check at startup is returned). Use it before a task to see whether the tools you need exist in this version (app_capabilities lists them).',
    params: z.object({ check: z.boolean().default(false).describe('Look for a newer version now.') }),
    history: false,
    async run(ctx, p) {
      const updater = ctx.services.updater;
      if (!updater) return { current: 'unknown', channel: 'stable', available: null, lastCheck: null, phase: 'unsupported' };
      return p.check ? await updater.check() : updater.status();
    },
  }),
];
