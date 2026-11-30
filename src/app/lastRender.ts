/** The last render the user or an agent started, for "repeat last render" (Ctrl+Shift+R). */
export interface LastRender {
  command: 'render.video' | 'render.image';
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
