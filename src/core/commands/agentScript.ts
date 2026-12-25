// script.run (JavaScript in a sandboxed worker, Python as a subprocess) and app.capabilities.
import { z } from 'zod';
import { emitAgentEvent } from '../agent/events';
import { createScriptSession, parsePythonLine, type ScriptStats } from '../agent/script';
import type { AgentToolsService } from '../agent/service';
import { activeDoc } from '../state';
import type { AnyCommand, CommandContext } from './registry';
import { defineCommand } from './registry';
import { restoreDocuments } from './transaction';

/** Default and largest run time of a script. MCP calls of script_run may take up to 180 s (src-tauri agent_tools.rs). */
export const DEFAULT_SCRIPT_TIMEOUT = 60_000;
export const MAX_SCRIPT_TIMEOUT = 170_000;

/** How long the end of a script waits for commands it did not await (a field so tests can shorten it). */
export const scriptTimings = { settleMs: 10_000 };

export const JS_API_HINT =
  'JAVASCRIPT runs in a sandboxed Web Worker (no DOM, no network: fetch / XMLHttpRequest / WebSocket / importScripts are removed; killed after timeoutMs) as the body of an async function with these globals: ' +
  '`args` (the "args" value), `console.log / warn / error` (output is returned and shown in the script console), and `tessel`: ' +
  '`await tessel.execute(commandIdOrToolName, params)` runs any editor command and returns its result (e.g. tessel.execute("scene_add_primitive", { type: "cube" })); ' +
  '`tessel.addMesh(spec)` queues one mesh (the params of scene_add_mesh) and `await tessel.flush()` adds all queued meshes in ONE step (also done automatically at the end and before every execute); `await tessel.addMeshes([spec, ...])` adds a list at once and returns the ids - use these for bulk content, they avoid per-object work: 1,000 houses take well under a second; ' +
  '`await tessel.state()` returns { objects: [{ id, name, groupId, materialId, visible, position, rotation, scale, vertexCount, faceCount, meta }], groups, materials } (no meshes); `await tessel.getObject(idOrName)` returns one object with its mesh; ' +
  'helpers `tessel.box(w, h, d)` and `tessel.prism(points2d, height)` return { positions, faces } for quick geometry. The value the script returns (JSON) is the "result".';

export const PYTHON_HINT =
  'PYTHON runs as a subprocess of the desktop app (python / python3 / py from PATH; check app_capabilities). It talks to Tessel by printing NDJSON lines {"tool": "scene_add_mesh", "params": {...}} to stdout, which Tessel runs in order while the script is running; other output is console text. ' +
  '`import tessel` gives `tessel.args`, `tessel.call(tool, **params)`, `tessel.add_meshes(items)` (one bulk step) and `tessel.log(...)`. It is one-way: Python cannot read results or the scene (use JavaScript for that).';

function service(ctx: CommandContext): AgentToolsService {
  if (!ctx.services.agent) throw new Error('Scripts need the desktop editor (the agent tools service is not available)');
  return ctx.services.agent;
}

/** Commands, by id and by MCP tool name, as scripts address them. */
export function createScriptCommands(all: () => readonly AnyCommand[]) {
  let byName: Map<string, AnyCommand> | null = null;
  const lookup = (name: string): AnyCommand | undefined => {
    if (!byName) {
      byName = new Map();
      for (const def of all()) byName.set(def.id.replaceAll('.', '_'), def);
      for (const def of all()) byName.set(def.id, def);
    }
    return byName.get(name);
  };

  return [
    defineCommand({
      id: 'script.run',
      title: 'Skript ausführen',
      description:
        'Run a script inside Tessel with access to the scene - generate thousands of objects without sending every vertex through MCP, or build parametric models. ' +
        '`language` "js" (default) or "python"; the script is `code`, or `file` (an absolute path to a .js / .mjs / .py file). `args` is any JSON value handed to the script. ' +
        JS_API_HINT +
        ' ' +
        PYTHON_HINT +
        ' The whole script is ONE undo step and all-or-nothing: if it fails (an error, a failing command, the timeout), every change it made is rolled back (documents it opened are closed again) and the error names the cause, with the console output so far. A script works only in the document it was started in: commands cannot take a documentId for another document. ' +
        'Returns { ok: true, result, logs: [{ level, text }], commands (commands run), objectsAdded, durationMs }.',
      params: z.object({
        language: z.enum(['js', 'python']).default('js'),
        code: z.string().max(5_000_000).optional(),
        file: z.string().min(1).optional(),
        args: z.unknown().optional(),
        timeoutMs: z.number().int().min(100).max(MAX_SCRIPT_TIMEOUT).default(DEFAULT_SCRIPT_TIMEOUT),
      }),
      async run(ctx, p) {
        if ((p.code === undefined) === (p.file === undefined)) throw new Error('Give exactly one of "code" or "file"');
        const agent = service(ctx);
        const started = Date.now();
        const stats: ScriptStats = { commands: 0, objectsAdded: 0, logs: [] };
        // The script is bound to the document it starts in, whatever it opens or activates meanwhile.
        const docId = activeDoc(ctx.get()).id;
        const session = createScriptSession(ctx, docId, lookup, stats);
        const host = session.host;
        const before = ctx.get();
        let result: unknown = null;
        try {
          if (p.language === 'js') {
            if (!agent.runJs) throw new Error('JavaScript scripts are not available in this editor');
            let code = p.code;
            if (code === undefined) {
              if (!/\.(m?js)$/i.test(p.file!)) throw new Error('A JavaScript file must end in .js or .mjs');
              if (!agent.readScriptFile) throw new Error('Script files can only be read in the desktop app');
              code = await agent.readScriptFile(p.file!);
            }
            result = await agent.runJs(code, p.args ?? null, host, p.timeoutMs);
          } else {
            const python = agent.python;
            if (!python) throw new Error('Python scripts need the desktop app: Tessel runs them as a python subprocess. Use language "js" instead (it runs inside Tessel).');
            const info = await python.info();
            if (!info.available) throw new Error('No Python found: Tessel looks for "python", "python3" and "py" on the PATH. Install Python 3 or use language "js" (it runs inside Tessel, no installation needed).');
            if (p.file !== undefined && !/\.py$/i.test(p.file)) throw new Error('A Python file must end in .py');
            // Lines arrive while the script runs; they are run strictly in order.
            let queue: Promise<void> = Promise.resolve();
            let failure: Error | null = null;
            const run = await python.run({ code: p.code, file: p.file, args: p.args ?? null, timeoutMs: p.timeoutMs }, (line) => {
              const parsed = parsePythonLine(line);
              queue = queue.then(async () => {
                if (failure) return;
                try {
                  if (parsed.kind === 'log') await host({ op: 'log', level: 'log', text: parsed.text });
                  else await host({ op: 'execute', command: parsed.command, params: parsed.params });
                } catch (error) {
                  failure = new Error(`${parsed.kind === 'command' ? parsed.command : 'output'}: ${error instanceof Error ? error.message : String(error)}`);
                }
              });
            });
            await queue;
            if (failure) throw failure;
            if (run.timedOut) throw new Error(`The script did not finish within ${p.timeoutMs} ms and was stopped`);
            if (run.exitCode !== 0) throw new Error(`Python exited with code ${run.exitCode}${run.stderr ? `:\n${run.stderr.slice(-4000)}` : ''}`);
            if (run.stderr.trim()) stats.logs.push({ level: 'warn', text: run.stderr.slice(-4000) });
          }
          // Commands the script did not wait for finish now, before the script counts as done.
          if (!(await session.settle(scriptTimings.settleMs))) {
            throw new Error('commands the script did not await were still running when it ended; its changes were undone');
          }
          session.end();
        } catch (error) {
          // All or nothing. First the script loses the ability to write (a command still running, e.g. at the
          // timeout, fails at its next write), then what is running is awaited, then everything is put back:
          // the script's document as it was, documents the script opened closed again.
          session.end();
          await session.settle(scriptTimings.settleMs);
          // Only the script's own document and the documents the script itself opened: what happened in other
          // tabs meanwhile (edits, documents the user opened) stays.
          ctx.set((app) => {
            const kept = Object.fromEntries(Object.entries(app.docs).filter(([id]) => !session.created.has(id)));
            if (before.docs[docId] && kept[docId]) kept[docId] = before.docs[docId];
            const restored = restoreDocuments(app, { docs: kept, activeDocId: before.activeDocId }, false).app;
            // Run for another document than the visible one, the script's context shows that document as the
            // active one and puts the real active id back after this update: if the script activated a document
            // it opened, that is the closed one. Name another open document instead (the visible tab was one
            // of those that were open before).
            if (session.activatedCreated && app.activeDocId === docId && restored.activeDocId === docId) {
              const other = restored.docOrder.find((id) => id !== docId && !session.created.has(id));
              if (other) return { ...restored, activeDocId: other };
            }
            return restored;
          });
          const message = error instanceof Error ? error.message : String(error);
          const output = stats.logs.length > 0 ? `\nConsole output:\n${stats.logs.slice(-30).map((l) => `[${l.level}] ${l.text}`).join('\n')}` : '';
          emitAgentEvent({ type: 'script-done', ok: false, message });
          throw new Error(`The script failed and its changes were undone: ${message}${output}`);
        }
        emitAgentEvent({ type: 'script-done', ok: true, message: `${stats.commands} commands, ${stats.objectsAdded} objects` });
        return { ok: true, result: result ?? null, logs: stats.logs, commands: stats.commands, objectsAdded: stats.objectsAdded, durationMs: Date.now() - started };
      },
    }),

    defineCommand({
      id: 'app.capabilities',
      title: 'Fähigkeiten abfragen',
      description:
        'What this Tessel can do, to check before a task that the tools it needs exist: { version, tools (every MCP tool name: editor commands and native tools), toolCount, features: { feature: true/false }, documentFormats }. ' +
        'Features: viewport, contactSheets, saveTo, survey, scriptJs, scriptPython (a python executable was found), pythonVersion, renderer (path tracer), fonts, bake, meta, groupSync, sceneCheck, visibleObjects, validateReferences. Changes nothing.',
      params: z.object({}),
      history: false,
      async run(ctx) {
        const agent = ctx.services.agent ?? null;
        const info = agent?.appInfo ? await agent.appInfo().catch(() => null) : null;
        const python = agent?.python ? await agent.python.info().catch(() => ({ available: false })) : { available: false };
        const editorTools = all().map((def) => def.id.replaceAll('.', '_'));
        const native = info?.nativeTools ?? [];
        const tools = [...new Set([...editorTools, ...native])].sort();
        return {
          version: info?.version ?? 'unknown',
          tools,
          toolCount: tools.length,
          nativeTools: native,
          documentFormats: ['free', 'minecraft_java', 'minecraft_item', 'minecraft_factory'],
          features: {
            viewport: ctx.services.viewport != null,
            contactSheets: agent != null,
            saveTo: agent != null,
            survey: agent != null && ctx.services.viewport != null,
            scriptJs: agent?.runJs !== undefined,
            scriptPython: python.available,
            ...('version' in python && python.version ? { pythonVersion: python.version } : {}),
            renderer: ctx.services.renderer != null,
            fonts: ctx.services.fonts != null,
            bake: ctx.services.baker != null,
            meta: true,
            groupSync: true,
            sceneCheck: true,
            visibleObjects: true,
            validateReferences: true,
          },
        };
      },
    }),
  ];
}
