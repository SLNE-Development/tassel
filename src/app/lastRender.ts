/** The last render.image the user or an agent started, for "repeat last render" (Ctrl+Shift+R). */
export interface LastRender {
  params: unknown;
  documentId?: string;
}

let lastRender: LastRender | null = null;

export function getLastRender(): LastRender | null {
  return lastRender;
}

export function setLastRender(render: LastRender): void {
  lastRender = render;
}
