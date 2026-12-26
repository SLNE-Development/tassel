import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { z } from 'zod';
import { noteAgentActivity } from '../app/agentActivity';
import { execute, useApp } from '../app/store';
import { commands, commandsById } from '../core/commands';
import { documentIdDescription, documentTargeting } from '../core/commands/targeting';
import { formatNote } from '../core/formats';
import { own } from '../core/state';
import type { AppState } from '../core/types';
import { agentBeforeWrite, agentFilesReplaced, agentGit } from '../ui/projects/projectsStore';
import { agentOpenProject } from './openFile';
import { agentBeforeSave, agentRememberTime } from './saveGuard';

export interface McpStatus {
  running: boolean;
  url: string;
  /** Access token MCP clients must send as `Authorization: Bearer <token>`. */
  token: string;
  error: string | null;
}

/** One entry of the manifest sent to the backend with `mcp_register_commands`. */
interface CommandManifestEntry {
  /** MCP tool name: the command id with dots replaced by underscores. */
  name: string;
  /** Command id as understood by `execute`. */
  id: string;
  description: string;
  inputSchema: unknown;
}

/** Payload of the `mcp://call` event the backend emits for every tool call. */
interface McpCall {
  requestId: string;
  command: string;
  params: unknown;
}

const CALL_EVENT = 'mcp://call';
/** Emitted by the backend when it gave up waiting for a call (`{ requestId }`): the call is dropped if it has not started. */
const CANCEL_EVENT = 'mcp://cancel';

/** Calls that have been received and not yet answered, by request id. */
const inflight = new Map<string, AbortController>();

/**
 * The calls that open and close a transaction batch. They are never withdrawn: a begin that ran but was
 * withdrawn on the backend leaves the transaction open, and a commit or rollback that never runs leaves the
 * batch's changes in place with the transaction still open.
 */
const TRANSACTION_BRACKET = new Set(['history.begin_transaction', 'history.commit_transaction', 'history.rollback_transaction']);

/** The backend reported a time-out for this request: a call still waiting in the command queue must not run later. */
export function cancelCall(requestId: string): void {
  inflight.get(requestId)?.abort();
}

/** The command's input schema plus the optional `documentId` every tool call may carry (see `splitDocumentId`). */
function inputSchema(def: (typeof commands)[number]): unknown {
  // io: 'input' describes what callers send, so fields with defaults are not required.
  const schema = z.toJSONSchema(def.params, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  if (Object.hasOwn(properties, 'documentId')) return schema;
  return { ...schema, properties: { ...properties, documentId: { type: 'string', description: documentIdDescription(def.id) } } };
}

export function buildManifest(): CommandManifestEntry[] {
  return commands.map((def) => ({
    name: def.id.replaceAll('.', '_'),
    id: def.id,
    // Commands that only work in some document formats say so first.
    description: formatNote(def.id, def.formats) + def.description,
    inputSchema: inputSchema(def),
  }));
}

/**
 * Takes the per-call `documentId` out of the params of a tool call: it is not a parameter of the
 * command but says which open document the command runs against (`execute`'s option). A command that
 * has a parameter of that name of its own keeps it.
 */
export function splitDocumentId(command: string, params: unknown): { params: unknown; documentId?: string } {
  if (typeof params !== 'object' || params === null || Array.isArray(params) || !Object.hasOwn(params, 'documentId')) return { params };
  const def = commandsById.get(command);
  if (def && 'documentId' in def.params.shape) return { params };
  const { documentId, ...rest } = params as Record<string, unknown>;
  if (documentId === undefined || documentId === null) return { params: rest };
  if (typeof documentId !== 'string') throw new Error('documentId must be a string: the id of an open document (see document_list)');
  return { params: rest, documentId };
}

/** Reserved per-call field: the backend adds it to every command of a transaction batch (src-tauri batch.rs). */
export const TRANSACTION_FIELD = 'transactionLabel';

/**
 * Takes the transaction label the backend adds to the commands of a `batch { transaction: true }` out of the
 * params: it is not a parameter of the command but names the transaction the command belongs to
 * (`execute`'s `transaction` option). Calls without it (the user, a second MCP client) are not the batch's.
 */
export function splitTransactionLabel(params: unknown): { params: unknown; transaction?: string } {
  if (typeof params !== 'object' || params === null || Array.isArray(params) || !Object.hasOwn(params, TRANSACTION_FIELD)) return { params };
  const { [TRANSACTION_FIELD]: label, ...rest } = params as Record<string, unknown>;
  return typeof label === 'string' && label !== '' ? { params: rest, transaction: label } : { params: rest };
}

/**
 * The open document a tool call works in, for the activity indicator on its tab; null for calls that are
 * not about one document (listing documents, preferences, ...). `params` and `documentId` as `splitDocumentId` returns them.
 */
export function workedDocument(app: AppState, command: string, params: unknown, documentId?: string): string | null {
  const given = (key: string): string | undefined => {
    const value = typeof params === 'object' && params !== null && Object.hasOwn(params, key) ? (params as Record<string, unknown>)[key] : undefined;
    return typeof value === 'string' ? value : undefined;
  };
  let id: string | undefined;
  switch (documentTargeting(command)) {
    case 'ignored':
      return null;
    case 'as-param':
      // Looking around without naming a document is not working in one.
      id = given('documentId');
      break;
    case 'as-id':
      id = given('id') ?? documentId ?? app.activeDocId;
      break;
    default:
      id = documentId ?? app.activeDocId;
  }
  return id !== undefined && own(app.docs, id) ? id : null;
}

/** Commands that return the document they added as `id`. */
const OPENING_COMMANDS = new Set(['document.new', 'document.load', 'document.import_java']);

function errorMessage(error: unknown): string {
  if (error instanceof z.ZodError) return `Invalid parameters:\n${z.prettifyError(error)}`;
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Calls of the backend's own tools that need the editor. They are not commands, so no client can call them
 * by name; the backend builds their parameters.
 */
const INTERNAL_CALLS = new Map<string, (params: never, options: { transaction?: string }) => unknown>([
  ['projects.agent_git', agentGit],
  ['projects.before_write', agentBeforeWrite],
  ['projects.files_replaced', agentFilesReplaced],
  ['files.before_save', agentBeforeSave],
  ['files.saved', agentRememberTime],
  ['files.open_project', agentOpenProject],
]);

/** Runs one tool call of an MCP client and sends its result back. Exported for tests. */
export async function handleCall({ requestId, command, params }: McpCall): Promise<void> {
  let response: { requestId: string; ok: boolean; result: unknown; error: string | null };
  const controller = new AbortController();
  const withdrawable = !TRANSACTION_BRACKET.has(command);
  if (withdrawable) inflight.set(requestId, controller);
  try {
    const tagged = splitTransactionLabel(params ?? {});
    const internal = INTERNAL_CALLS.get(command);
    if (internal) {
      // What an internal call opens or changes through `execute` belongs to the batch it is part of (file_open in a transaction).
      const options = tagged.transaction === undefined ? {} : { transaction: tagged.transaction };
      await reply({ requestId, ok: true, result: await internal(tagged.params as never, options), error: null }, command);
      return;
    }
    const call = splitDocumentId(command, tagged.params);
    // Shown on that document's tab, from the start of the call (it may take a while) to a few seconds after its end.
    const worked = workedDocument(useApp.getState(), command, call.params, call.documentId);
    if (worked) noteAgentActivity(worked);
    // The label tells an open transaction which commands are the batch's own (see ExecuteOptions.transaction).
    const result = await execute(command, call.params, {
      origin: 'agent',
      ...(withdrawable ? { signal: controller.signal } : {}),
      ...(call.documentId === undefined ? {} : { documentId: call.documentId }),
      ...(tagged.transaction === undefined ? {} : { transaction: tagged.transaction }),
    });
    const opened = OPENING_COMMANDS.has(command) ? (result as { id?: unknown } | null)?.id : undefined;
    if (typeof opened === 'string') noteAgentActivity(opened);
    else if (worked && own(useApp.getState().docs, worked)) noteAgentActivity(worked);
    response = { requestId, ok: true, result: result ?? null, error: null };
  } catch (error) {
    response = { requestId, ok: false, result: null, error: errorMessage(error) };
  } finally {
    inflight.delete(requestId);
  }
  await reply(response, command);
}

async function reply(response: { requestId: string; ok: boolean; result: unknown; error: string | null }, command: string): Promise<void> {
  try {
    await invoke('mcp_respond', response);
  } catch (error) {
    // The request timed out on the backend or the result could not be serialized.
    console.warn(`MCP: could not deliver the result of ${command}`, error);
  }
}

let started: Promise<void> | null = null;

async function start(): Promise<void> {
  // Listen before registering: the backend only forwards calls once commands are registered.
  await listen<McpCall>(CALL_EVENT, (event) => {
    void handleCall(event.payload);
  });
  await listen<{ requestId: string }>(CANCEL_EVENT, (event) => cancelCall(event.payload.requestId));
  await invoke('mcp_register_commands', { commands: buildManifest() });
}

/** Connects the command registry to the MCP server in the Tauri backend. No-op outside Tauri. */
export async function startMcpBridge(): Promise<void> {
  if (!isTauri()) return;
  // Only ever start once, however often this is called (React strict mode, hot reload of callers).
  started ??= start().catch((error: unknown) => {
    started = null;
    throw error;
  });
  return started;
}

/** MCP server status, or null when not running inside Tauri. */
export async function getMcpStatus(): Promise<McpStatus | null> {
  if (!isTauri()) return null;
  return invoke<McpStatus>('mcp_status');
}
