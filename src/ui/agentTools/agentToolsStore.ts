// UI state of the agent tools: the script console, the scene check panel, the survey dialog and the gallery.
// Fed by the panels themselves and by agent events (core/agent/events.ts), so that what an agent does over
// MCP shows up here too.
import { create } from 'zustand';
import type { Finding } from '../../core/agent/checks';
import { checkRules, type CheckRule } from '../../core/agent/checks';

export interface ConsoleLine {
  level: 'log' | 'warn' | 'error' | 'info';
  text: string;
}

export interface GalleryImage {
  label: string;
  base64?: string;
  path?: string;
}

export const SCRIPT_EXAMPLE = `// 100 Häuser in einem Schritt
for (let i = 0; i < 100; i++) {
  const x = (i % 10) * 12, z = Math.floor(i / 10) * 12;
  tessel.addMesh({ name: 'Haus ' + i, ...tessel.box(8, 6 + (i % 3) * 3, 8), position: [x, 0, z], meta: { kind: 'building' } });
}
return (await tessel.state()).objects.length;
`;

interface AgentToolsUi {
  // Script console
  code: string;
  language: 'js' | 'python';
  args: string;
  running: boolean;
  lines: ConsoleLine[];
  // Scene check
  rules: CheckRule[];
  checking: boolean;
  findings: Finding[] | null;
  /** The document the findings belong to. */
  findingsDocId: string | null;
  total: number;
  // Survey dialog and gallery
  surveyOpen: boolean;
  galleryOpen: boolean;
  galleryTitle: string;
  images: GalleryImage[];
}

const MAX_LINES = 2000;

export const useAgentToolsUi = create<AgentToolsUi>(() => ({
  code: SCRIPT_EXAMPLE,
  language: 'js',
  args: '',
  running: false,
  lines: [],
  rules: [...checkRules],
  checking: false,
  findings: null,
  findingsDocId: null,
  total: 0,
  surveyOpen: false,
  galleryOpen: false,
  galleryTitle: '',
  images: [],
}));

export function appendConsole(...lines: ConsoleLine[]): void {
  useAgentToolsUi.setState((s) => ({ lines: [...s.lines, ...lines].slice(-MAX_LINES) }));
}

export function showGallery(title: string, images: GalleryImage[]): void {
  useAgentToolsUi.setState({ galleryOpen: true, galleryTitle: title, images });
}

/** Stores the findings of a scene check together with the document they were found in. */
export function setCheckResult(documentId: string, findings: Finding[], total: number): void {
  useAgentToolsUi.setState({ findings, findingsDocId: documentId, total });
}

/** The findings to show for the active document: none when the last check ran on another document. */
export function findingsFor(ui: Pick<AgentToolsUi, 'findings' | 'findingsDocId' | 'total'>, activeDocId: string): { findings: Finding[] | null; total: number } {
  return ui.findingsDocId === activeDocId ? { findings: ui.findings, total: ui.total } : { findings: null, total: 0 };
}

/** The zoomed gallery image, or null when none is zoomed or its index no longer exists. */
export function validZoom(zoomed: number | null, count: number): number | null {
  return zoomed !== null && zoomed >= 0 && zoomed < count ? zoomed : null;
}
