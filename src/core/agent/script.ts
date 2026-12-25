// The editor side of script.run: answers what a running script asks for (run a command, add many meshes at
// once, read the scene) and parses the NDJSON lines a Python script prints. DOM-free; the sandbox itself (a
// worker, a subprocess) is in src/agentTools.
import { z } from 'zod';
import { commandAllowedIn, docFormat } from '../formats';
import { activeDoc } from '../state';
import type { DocState } from '../types';
import type { AnyCommand, CommandContext } from '../commands/registry';
import { updateDocState } from '../commands/registry';
import { withRollback } from '../commands/rollback';
import { resolveObjectId } from '../refs';
import { addMeshes, meshSpecSchema } from './meshes';
import { emitAgentEvent } from './events';
import type { ScriptHandler, ScriptRequest } from './service';

/** Commands a script may not run: no nesting, no undo/redo inside the one undo step a script is, no closing tabs. */
export function scriptMayRun(commandId: string): boolean {
  return !/^(script\.|history\.|document\.(close|switch|load|new)|app\.set_workspace|preferences\.)/.test(commandId);
}

export interface ScriptStats {
  commands: number;
  objectsAdded: number;
  logs: { level: 'log' | 'warn' | 'error'; text: string }[];
}

/** Most log lines a result carries (the UI console shows them all as they come). */
export const MAX_SCRIPT_LOGS = 500;

const itemsSchema = z.array(meshSpecSchema).max(200_000);

/** A compact view of the document for scripts: everything but the meshes. */
export function scriptSceneSummary(state: DocState) {
  return {
    objects: state.order.map((id) => {
      const o = state.objects[id];
      return {
        id,
        name: o.name,
        groupId: o.groupId,
        materialId: o.materialId,
        visible: o.visible,
        position: o.transform.position,
        rotation: o.transform.rotation,
        scale: o.transform.scale,
        vertexCount: o.mesh.positions.length / 3,
        faceCount: o.mesh.faces.length,
        ...(o.meta ? { meta: o.meta } : {}),
      };
    }),
    groups: state.groupOrder.map((id) => ({ id, name: state.groups[id].name, parentId: state.groups[id].parentId })),
    materials: Object.values(state.materials).map((m) => ({ id: m.id, name: m.name, baseColor: m.baseColor })),
  };
}

/**
 * The handler for one script run in `ctx` (the document the script works in). Commands run directly - not
 * through the command queue (the script itself is the running command) and without undo steps of their own:
 * the whole script is one undo step.
 */
export function createScriptHost(ctx: CommandContext, lookup: (name: string) => AnyCommand | undefined, stats: ScriptStats): ScriptHandler {
  const log = (level: 'log' | 'warn' | 'error', text: string) => {
    if (stats.logs.length < MAX_SCRIPT_LOGS) stats.logs.push({ level, text });
    else if (stats.logs.length === MAX_SCRIPT_LOGS) stats.logs.push({ level: 'warn', text: `... more output is left out (only the first ${MAX_SCRIPT_LOGS} lines are kept)` });
    emitAgentEvent({ type: 'script-log', level, text });
  };
  return async (request: ScriptRequest) => {
    switch (request.op) {
      case 'log':
        log(request.level, String(request.text));
        return null;
      case 'state':
        return scriptSceneSummary(activeDoc(ctx.get()).state);
      case 'getObject': {
        const state = activeDoc(ctx.get()).state;
        return state.objects[resolveObjectId(state, String(request.id))];
      }
      case 'addMeshes': {
        const parsed = itemsSchema.safeParse(request.items);
        if (!parsed.success) throw new Error(`addMeshes: invalid items:\n${z.prettifyError(parsed.error)}`);
        let ids: string[] = [];
        updateDocState(ctx, (state) => {
          const result = addMeshes(state, parsed.data);
          ids = result.objects.map((o) => o.id);
          return result.state;
        });
        stats.objectsAdded += ids.length;
        stats.commands++;
        return ids;
      }
      case 'execute': {
        const def = lookup(String(request.command));
        if (!def) throw new Error(`Unknown command "${String(request.command).slice(0, 80)}"`);
        if (!scriptMayRun(def.id)) throw new Error(`${def.id} cannot be run from a script`);
        const doc = activeDoc(ctx.get());
        if (!commandAllowedIn(def.id, def.formats, docFormat(doc.state))) throw new Error(`${def.id} is not available in this document`);
        const params = def.params.parse(request.params ?? {});
        const before = activeDoc(ctx.get()).state.order.length;
        // A script may catch the error and go on: the failed command must leave nothing behind.
        const attempt = withRollback(def, ctx);
        let result: unknown;
        try {
          result = await def.run(attempt.ctx, params);
        } catch (error) {
          attempt.rollback();
          throw error;
        }
        stats.commands++;
        stats.objectsAdded += Math.max(0, activeDoc(ctx.get()).state.order.length - before);
        return result ?? { ok: true };
      }
    }
  };
}

/** What one stdout line of a Python script means. */
export type PythonLine = { kind: 'command'; command: string; params: unknown } | { kind: 'log'; text: string };

/**
 * A line `{"tool": "scene_add_mesh", "params": {...}}` (or `"command"` instead of `"tool"`) is a command;
 * everything else is console output.
 */
export function parsePythonLine(line: string): PythonLine {
  const text = line.replace(/\r$/, '');
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const value = JSON.parse(trimmed) as Record<string, unknown>;
      const command = typeof value.tool === 'string' ? value.tool : typeof value.command === 'string' ? value.command : null;
      if (command) return { kind: 'command', command, params: value.params ?? {} };
    } catch {
      // Not JSON after all: plain output.
    }
  }
  return { kind: 'log', text };
}

/**
 * The `tessel` module a Python script can import: `tessel.args`, `tessel.call(tool, **params)`,
 * `tessel.add_meshes(items)` and `tessel.log(...)`. Commands are printed as NDJSON; the editor runs them
 * in order while the script is still running. One way only: a script cannot read results.
 */
export const PYTHON_MODULE = `"""Tessel scripting helpers (generated by Tessel)."""
import json as _json
import os as _os
import sys as _sys

args = _json.loads(_os.environ.get("TESSEL_ARGS", "null"))


def call(tool, **params):
    """Runs a Tessel tool, e.g. call("scene_add_primitive", type="cube"). Results are not returned."""
    _sys.stdout.write(_json.dumps({"tool": tool, "params": params}) + "\\n")
    _sys.stdout.flush()


def add_meshes(items):
    """Adds many meshes in one step: items are dicts with the parameters of scene_add_mesh."""
    call("scene_add_meshes", items=list(items))


def log(*values):
    _sys.stdout.write(" ".join(str(v) for v in values) + "\\n")
    _sys.stdout.flush()
`;
