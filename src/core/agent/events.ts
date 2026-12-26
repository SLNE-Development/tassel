// Notifications from agent-tool commands to the UI (toasts, the gallery, the check panel, the script console),
// so that what an agent does over MCP is visible. Plain listeners: core stays DOM-free.
import type { Finding } from './checks';

export type AgentEvent =
  | { type: 'sync'; command: string; groupName: string | null; added: number; changed: number; unchanged: number; removed: number }
  | { type: 'gallery'; title: string; images: { label: string; base64?: string; path?: string }[] }
  | { type: 'check'; documentId: string; findings: Finding[]; total: number; rules: string[] }
  | { type: 'script-log'; level: 'log' | 'warn' | 'error'; text: string }
  | { type: 'script-done'; ok: boolean; message: string };

type Listener = (event: AgentEvent) => void;
const listeners = new Set<Listener>();

/** Subscribes to agent events; returns the unsubscribe function. */
export function onAgentEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells every listener; a failing listener never breaks the command. */
export function emitAgentEvent(event: AgentEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      console.warn('Agent event listener failed', error);
    }
  }
}
