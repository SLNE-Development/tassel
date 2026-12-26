// Texture library: textures that live as PNG files in a resource pack (a project's own
// `assets/<namespace>/textures/**`, extra library folders, or the vanilla assets) and that documents
// *link* to by resource location instead of embedding a copy for good. DOM-free and I/O-free: the
// files are reached through `TextureLibraryService` (implemented in src/texlib).

import { textureEntry } from './minecraft/textures';
import { parseResourceLocation } from './minecraftAssets';
import type { Doc, DocState, Texture } from './types';

/** Where a linked texture lives: `namespace:path`, `path` below `textures/` without `.png` (e.g. `block/oak_planks`). */
export interface TextureLink {
  readonly namespace: string;
  readonly path: string;
}

/** `namespace:path`, always with the namespace. */
export function linkLocation(link: TextureLink): string {
  return `${link.namespace}:${link.path}`;
}

/** As a Minecraft model writes it: the namespace is left out when it is `minecraft`. */
export function shortLinkLocation(link: TextureLink): string {
  return link.namespace === 'minecraft' ? link.path : linkLocation(link);
}

/**
 * Parses what a user or agent may type for a texture: `ns:folder/name`, `folder/name` (default
 * namespace), with or without `.png`, a leading `textures/`, or a whole `assets/ns/textures/...png` path.
 */
export function parseTextureLocation(text: string, defaultNamespace = 'minecraft'): TextureLink {
  let raw = text.trim().replace(/\\/g, '/');
  const fromFile = fileTextureLink(raw);
  if (fromFile) return fromFile;
  raw = raw.replace(/\.png$/i, '');
  const colon = raw.indexOf(':');
  const namespace = colon >= 0 ? raw.slice(0, colon) : '';
  let path = colon >= 0 ? raw.slice(colon + 1) : raw;
  path = path.replace(/^textures\//, '');
  const parsed = parseResourceLocation(`${namespace || defaultNamespace}:${path}`);
  return { namespace: parsed.namespace, path: parsed.path };
}

/** Parses a location or returns null instead of throwing. */
export function tryTextureLocation(text: string, defaultNamespace?: string): TextureLink | null {
  try {
    return parseTextureLocation(text, defaultNamespace);
  } catch {
    return null;
  }
}

/** The folder part of the path (`block` for `block/stone`, '' for `stone`). */
export function linkFolder(link: TextureLink): string {
  const slash = link.path.lastIndexOf('/');
  return slash < 0 ? '' : link.path.slice(0, slash);
}

/** The file name without `.png`. */
export function linkName(link: TextureLink): string {
  return link.path.slice(link.path.lastIndexOf('/') + 1);
}

export function joinLink(namespace: string, folder: string, name: string): TextureLink {
  const cleanFolder = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return parseTextureLocation(`${namespace}:${cleanFolder ? `${cleanFolder}/` : ''}${name}`);
}

export function sameLink(a: TextureLink | undefined, b: TextureLink | undefined): boolean {
  return !!a && !!b && a.namespace === b.namespace && a.path === b.path;
}

/** `assets/<ns>/textures/<path>.png` (or without `assets/` for a library whose root is an assets folder). */
export function textureFilePath(link: TextureLink, assets = 'assets'): string {
  return `${assets ? `${assets}/` : ''}${link.namespace}/textures/${link.path}.png`;
}

/** The link of a texture file path inside a pack, or null if the path is not a texture. */
export function fileTextureLink(file: string): TextureLink | null {
  const match = /^(?:.*\/)?assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(file.replace(/\\/g, '/')) ?? /^([^/]+)\/textures\/(.+)\.png$/i.exec(file.replace(/\\/g, '/'));
  if (!match) return null;
  try {
    const parsed = parseResourceLocation(`${match[1]}:${match[2]}`);
    return { namespace: parsed.namespace, path: parsed.path };
  } catch {
    return null;
  }
}

/** The Minecraft resource location of a texture with a link or a Java reference, else null. */
export function textureLink(texture: Pick<Texture, 'link' | 'java' | 'name'>): TextureLink | null {
  if (texture.link) return texture.link;
  if (!texture.java) return null;
  return tryTextureLocation(`${texture.java.namespace || 'minecraft'}:${texture.java.folder ? `${texture.java.folder.replace(/^\/+|\/+$/g, '')}/` : ''}${texture.name}`);
}

// ---- project configuration ------------------------------------------------------------------------

/** The small config file at the root of a project, shared with the team through git. */
export const PROJECT_CONFIG_FILE = 'tessel.project.json';

export interface ProjectTextureConfig {
  /** Namespace new library textures go into, e.g. `surf_textures`; null = ask / `minecraft`. */
  readonly defaultNamespace: string | null;
  /** Folder below `textures/` new textures go into, e.g. `block`. */
  readonly defaultFolder: string;
}

export interface ProjectConfig {
  readonly textures: ProjectTextureConfig;
}

export const defaultProjectConfig: ProjectConfig = { textures: { defaultNamespace: null, defaultFolder: 'block' } };

const NAMESPACE = /^[a-z0-9_.-]+$/;
const FOLDER = /^[a-z0-9_.\-/]*$/;

export function validNamespace(namespace: string): boolean {
  return NAMESPACE.test(namespace);
}

export function validFolder(folder: string): boolean {
  return FOLDER.test(folder) && !folder.startsWith('/') && !folder.endsWith('/') && !folder.split('/').some((p) => p === '..' || p === '.' || (p === '' && folder !== ''));
}

/** Reads the config leniently: unknown keys are ignored here (and kept by `serializeProjectConfig`), bad values fall back. */
export function parseProjectConfig(text: string | null | undefined): ProjectConfig {
  if (!text) return defaultProjectConfig;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${PROJECT_CONFIG_FILE} is not valid JSON`);
  }
  const textures = (raw && typeof raw === 'object' ? (raw as Record<string, unknown>).textures : undefined) as Record<string, unknown> | undefined;
  const namespace = typeof textures?.defaultNamespace === 'string' && validNamespace(textures.defaultNamespace) ? textures.defaultNamespace : null;
  const folder = typeof textures?.defaultFolder === 'string' && validFolder(textures.defaultFolder) ? textures.defaultFolder : defaultProjectConfig.textures.defaultFolder;
  return { textures: { defaultNamespace: namespace, defaultFolder: folder } };
}

/** The config as pretty JSON; other keys of the previous file (e.g. from newer Tessel versions) are kept. */
export function serializeProjectConfig(config: ProjectConfig, previous?: string | null): string {
  let base: Record<string, unknown> = {};
  try {
    const parsed: unknown = previous ? JSON.parse(previous) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, unknown>;
  } catch {
    // A broken file is replaced.
  }
  const oldTextures = base.textures && typeof base.textures === 'object' ? (base.textures as Record<string, unknown>) : {};
  const textures = { ...oldTextures, defaultNamespace: config.textures.defaultNamespace, defaultFolder: config.textures.defaultFolder };
  return `${JSON.stringify({ ...base, textures }, null, 2)}\n`;
}

// ---- animation (.mcmeta) --------------------------------------------------------------------------

export interface TextureAnimation {
  /** Number of frames (from the frame list, or the image height / frame height). */
  readonly frames: number;
  /** Ticks per frame (default 1). */
  readonly frametime: number;
  readonly interpolate: boolean;
  /** Pixel size of one frame. */
  readonly frameWidth: number;
  readonly frameHeight: number;
}

/** Animation info of a texture from its `.png.mcmeta`, or null if it has none or the file is unreadable. */
export function parseMcmeta(text: string | null | undefined, width: number, height: number): TextureAnimation | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const animation = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).animation : undefined;
  if (!animation || typeof animation !== 'object') return null;
  const a = animation as Record<string, unknown>;
  const positive = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
  // Without explicit sizes frames are square, as wide as the image.
  const frameWidth = positive(a.width) ?? (positive(a.height) ? width : Math.min(width, height));
  const frameHeight = positive(a.height) ?? frameWidth;
  const list = Array.isArray(a.frames) ? a.frames.length : 0;
  const frames = list > 0 ? list : Math.max(1, Math.floor(height / Math.max(1, frameHeight)) * Math.max(1, Math.floor(width / Math.max(1, frameWidth))));
  return { frames, frametime: positive(a.frametime) ?? 1, interpolate: a.interpolate === true, frameWidth, frameHeight };
}

// ---- library sources and entries --------------------------------------------------------------------

export const librarySourceKinds = ['project', 'folder', 'vanilla'] as const;
export type LibrarySourceKind = (typeof librarySourceKinds)[number];

export interface LibrarySource {
  /** `project:<id>`, `folder:<id>` or `vanilla`. */
  readonly id: string;
  readonly kind: LibrarySourceKind;
  readonly name: string;
  /** Absolute folder (not for vanilla). */
  readonly path?: string;
  readonly readOnly: boolean;
  /** False when the folder is missing or the vanilla assets are not configured. */
  readonly available: boolean;
}

/** One texture file of a source. */
export interface LibraryEntry {
  /** `namespace:path`. */
  readonly location: string;
  readonly namespace: string;
  readonly path: string;
  readonly source: string;
  readonly sourceKind: LibrarySourceKind;
  /** Relative to the source root. */
  readonly file: string;
  readonly width: number;
  readonly height: number;
  /** Bytes; 0 when unknown (vanilla). */
  readonly size: number;
  /** Last change in ms since 1970; 0 when unknown. */
  readonly modified: number;
  readonly animation: TextureAnimation | null;
  readonly readOnly: boolean;
}

/** Sources are searched in this order: the project first, then the extra folders, vanilla last. */
const sourceRank: Record<LibrarySourceKind, number> = { project: 0, folder: 1, vanilla: 2 };

/**
 * The entry a link resolves to: the first source (project, then library folders in their order, then
 * vanilla) that has a file at the location. `preferSource` wins if it has one.
 */
export function resolveLink(entries: readonly LibraryEntry[], link: TextureLink, preferSource?: string): LibraryEntry | null {
  const location = linkLocation(link);
  let best: LibraryEntry | null = null;
  for (const entry of entries) {
    if (entry.location !== location) continue;
    if (preferSource && entry.source === preferSource) return entry;
    if (!best || sourceRank[entry.sourceKind] < sourceRank[best.sourceKind]) best = entry;
  }
  return best;
}

export interface LibraryQuery {
  readonly source?: string;
  readonly namespace?: string;
  /** Folder below `textures/`; matches that folder and everything below it. */
  readonly folder?: string;
  /** Words that must all appear in the location (case-insensitive). */
  readonly search?: string;
}

/** Entries matching a query, sorted by location then source rank; a location shadowed by a higher-ranked source is kept (callers show both). */
export function filterEntries(entries: readonly LibraryEntry[], query: LibraryQuery): LibraryEntry[] {
  const words = (query.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const folder = query.folder?.replace(/^\/+|\/+$/g, '');
  return entries
    .filter((e) => !query.source || e.source === query.source)
    .filter((e) => !query.namespace || e.namespace === query.namespace)
    .filter((e) => !folder || e.path.startsWith(`${folder}/`))
    .filter((e) => words.every((w) => e.location.includes(w)))
    .sort((a, b) => a.location.localeCompare(b.location) || sourceRank[a.sourceKind] - sourceRank[b.sourceKind]);
}

/** Sorted by path segments, so that the folders inside one follow it: as a plain string "block-old" sorts before "block/ore". */
function sortFolders(folders: ReadonlySet<string>): string[] {
  const key = (folder: string) => folder.replaceAll('/', '\0');
  return [...folders].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

/** Namespaces and their folders (every level), for the browser tree. */
export function libraryTree(entries: readonly LibraryEntry[]): { namespace: string; folders: string[]; count: number }[] {
  const byNamespace = new Map<string, { folders: Set<string>; count: number }>();
  for (const entry of entries) {
    const item = byNamespace.get(entry.namespace) ?? { folders: new Set<string>(), count: 0 };
    item.count++;
    const parts = entry.path.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) item.folders.add(parts.slice(0, i).join('/'));
    byNamespace.set(entry.namespace, item);
  }
  return [...byNamespace.entries()]
    .sort(([a], [b]) => (a === 'minecraft' ? 1 : b === 'minecraft' ? -1 : a.localeCompare(b)))
    .map(([namespace, item]) => ({ namespace, folders: sortFolders(item.folders), count: item.count }));
}

// ---- what a document knows of a library file ---------------------------------------------------------

/** Why a save did not write a linked texture's library file. */
export type SkipCode = 'differs' | 'refused' | 'sameFile' | 'sourceUnavailable';

/** How many file contents are remembered per document and location; the oldest are forgotten first (that only makes a write refuse more often). */
const MAX_KNOWN = 32;

/**
 * What each document knows of each library file, and what the session has read. This decides whether a
 * save may write a library file, instead of marks on textures:
 * - `known`: every content of the file this document loaded, took or wrote itself;
 * - `written`: the last content it wrote itself.
 * The memory is not part of the undo history, so undo, redo, rollback and reopening do not touch it.
 */
export class LibraryMemory {
  private readonly items = new Map<string, { known: string[]; written?: string }>();
  private readonly seen = new Map<string, string>();

  /** `onChange` is called whenever something the UI shows (a status) may have changed. */
  constructor(private readonly onChange: () => void = () => {}) {}

  private key(documentId: string, location: string): string {
    return `${documentId}\n${location}`;
  }

  /** Whether the document ever loaded, took or wrote this content of the file. */
  knows(documentId: string, location: string, data: string): boolean {
    return this.items.get(this.key(documentId, location))?.known.includes(data) ?? false;
  }

  /** Whether the document knows any content of the file. */
  knowsAny(documentId: string, location: string): boolean {
    return (this.items.get(this.key(documentId, location))?.known.length ?? 0) > 0;
  }

  /** The last content the document wrote itself. */
  written(documentId: string, location: string): string | undefined {
    return this.items.get(this.key(documentId, location))?.written;
  }

  /** The document loaded or took this content of the file. */
  learn(documentId: string, location: string, data: string): void {
    const key = this.key(documentId, location);
    const item = this.items.get(key) ?? { known: [] };
    const at = item.known.indexOf(data);
    if (at >= 0) item.known.splice(at, 1);
    item.known.push(data);
    if (item.known.length > MAX_KNOWN) item.known.shift();
    this.items.set(key, item);
    this.onChange();
  }

  /** Painting a save skipped, by document and texture: it keeps the document unsaved for as long as the texture shows it. */
  private readonly keptPaint = new Map<string, { location: string; data: string; code: SkipCode }>();

  /** The document's own painting of this texture was not written to its library file, for the reason `code`. */
  keep(documentId: string, textureId: string, location: string, data: string, code: SkipCode): void {
    this.keptPaint.set(this.key(documentId, textureId), { location, data, code });
  }

  /** Why the painting of the texture was not written (see `keep`), if it is kept. */
  keptReason(documentId: string, textureId: string): SkipCode | undefined {
    return this.keptPaint.get(this.key(documentId, textureId))?.code;
  }

  /** Whether this image of the texture is painting that a save skipped and that is still not written. */
  isKept(documentId: string, textureId: string, data: string): boolean {
    return this.keptPaint.get(this.key(documentId, textureId))?.data === data;
  }

  /** The painting of the texture is written, replaced or gone: it no longer keeps the document unsaved. */
  unkeep(documentId: string, textureId: string): void {
    this.keptPaint.delete(this.key(documentId, textureId));
  }

  /** The document wrote this content to the file itself. */
  wrote(documentId: string, location: string, data: string): void {
    for (const [key, kept] of [...this.keptPaint]) if (key.startsWith(`${documentId}\n`) && kept.location === location) this.keptPaint.delete(key);
    this.learn(documentId, location, data);
    this.items.get(this.key(documentId, location))!.written = data;
    this.seen.set(location, data);
  }

  /** Whether the file at the location was read (or written) at all in this session. */
  wasRead(location: string): boolean {
    return this.seen.has(location);
  }

  /** The content the file had when it was last read or written in this session by anyone (for showing a status only: never decides a write). */
  latest(location: string): string | undefined {
    return this.seen.get(location);
  }

  /** A read of the file returned this content. */
  markRead(location: string, data: string): void {
    if (this.seen.get(location) === data) return;
    this.seen.set(location, data);
    this.onChange();
  }

  private readonly busy = new Map<string, number>();
  private readonly forgetLater = new Set<string>();

  /** A write for the document is running: what it knows is kept until the returned function is called. */
  hold(documentId: string): () => void {
    this.busy.set(documentId, (this.busy.get(documentId) ?? 0) + 1);
    return () => {
      const left = (this.busy.get(documentId) ?? 1) - 1;
      if (left > 0) return void this.busy.set(documentId, left);
      this.busy.delete(documentId);
      if (this.forgetLater.delete(documentId)) this.forget(documentId);
    };
  }

  /** The document is gone: forgets what it knew (after a running write for it has finished). */
  forget(documentId: string): void {
    if (this.busy.has(documentId)) {
      this.forgetLater.add(documentId);
      return;
    }
    const prefix = `${documentId}\n`;
    for (const key of [...this.items.keys()]) if (key.startsWith(prefix)) this.items.delete(key);
    for (const key of [...this.keptPaint.keys()]) if (key.startsWith(prefix)) this.keptPaint.delete(key);
  }

  /** The file moved: every document keeps what it knew of it. */
  move(from: string, to: string): void {
    const suffix = `\n${from}`;
    for (const [key, item] of [...this.items]) {
      if (!key.endsWith(suffix)) continue;
      this.items.set(`${key.slice(0, -from.length)}${to}`, { known: [...item.known], ...(item.written !== undefined ? { written: item.written } : {}) });
    }
    const latest = this.seen.get(from);
    if (latest !== undefined) this.seen.set(to, latest);
    this.onChange();
  }
}

/** The states of a document to look back through, newest first, from `from` (default: its current state) to the oldest. `from` that is not in the document's history is looked at first, then the past. */
export function lookBack(doc: Pick<Doc, 'state' | 'past' | 'future'>, from: DocState = doc.state): DocState[] {
  const timeline = [...doc.past, doc.state, ...doc.future];
  const at = timeline.indexOf(from);
  return at >= 0 ? timeline.slice(0, at + 1).reverse() : [from, ...[...doc.past].reverse()];
}

/** The texture in a state, if it is linked to `link` there. */
function linkedIn(state: DocState, textureId: string, link: TextureLink): Texture | undefined {
  const texture = Object.hasOwn(state.textures, textureId) ? state.textures[textureId] : undefined;
  return texture && sameLink(texture.link, link) ? texture : undefined;
}

/**
 * The file content a texture's image goes back to: walking `states` (newest first), the first image of the
 * texture (with this link) that the document knows. Undo moves it along, so no marks are needed. Undefined
 * when there is none (an image never seen in the file, or history that was trimmed).
 */
export function baseImage(memory: LibraryMemory, documentId: string, texture: Pick<Texture, 'id' | 'link'>, states: readonly DocState[]): string | undefined {
  if (!texture.link) return undefined;
  const location = linkLocation(texture.link);
  for (const state of states) {
    const image = linkedIn(state, texture.id, texture.link)?.data;
    if (image !== undefined && memory.knows(documentId, location, image)) return image;
  }
  return undefined;
}

/**
 * Whether an automatic write may replace the file. `file` is its content now (null: missing). It may when the
 * file still is what the texture's image goes back to (`base`) or what the document wrote itself last
 * (undoing one's own painting). A missing file is written again only if the document knew it.
 */
export function mayOverwrite(memory: LibraryMemory, documentId: string, location: string, base: string | undefined, file: string | null): boolean {
  if (file === null) return memory.knowsAny(documentId, location);
  return file === base || file === memory.written(documentId, location);
}

/**
 * Whether a linked texture shows an image that differs from the library file as last read, which an
 * automatic write would not replace. Computed; shown as the status "differs".
 */
export function differsFromFile(memory: LibraryMemory, doc: Pick<Doc, 'id' | 'state' | 'past' | 'future'>, texture: Pick<Texture, 'id' | 'data' | 'link'>): boolean {
  if (!texture.link) return false;
  const location = linkLocation(texture.link);
  const file = memory.latest(location);
  if (file === undefined || file === texture.data) return false;
  return !mayOverwrite(memory, doc.id, location, baseImage(memory, doc.id, texture, lookBack(doc)), file);
}

/** A short fingerprint of a file's content, to tell notices about different contents apart. */
export function fingerprint(data: string): string {
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let i = 0; i < data.length; i++) {
    const c = data.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  return `${data.length.toString(36)}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

// ---- rewriting references after a move ------------------------------------------------------------

/**
 * A model JSON with every texture reference to `from` changed to `to` (short form for minecraft), or
 * null when it has none. Only entries of the "textures" object count, written as a string or as an object
 * with a "sprite"; the file keeps its formatting where the references can be replaced in place. A leading
 * byte order mark is ignored for reading and kept.
 */
export function rewriteModelTextures(text: string, from: TextureLink, to: TextureLink): string | null {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = text.slice(bom.length);
  let model: unknown;
  try {
    model = JSON.parse(body);
  } catch {
    return null;
  }
  if (!model || typeof model !== 'object' || Array.isArray(model)) return null;
  const textures = (model as Record<string, unknown>).textures;
  if (!textures || typeof textures !== 'object' || Array.isArray(textures)) return null;
  const forms = new Set([linkLocation(from), shortLinkLocation(from)]);
  const matchingSprite = (value: unknown): string | null => {
    const sprite = textureEntry(value)?.sprite;
    if (sprite === undefined || sprite.startsWith('#')) return null;
    const link = tryTextureLocation(sprite);
    return link && sameLink(link, from) && forms.has(sprite) ? sprite : null;
  };
  const sprites = new Map(Object.entries(textures).flatMap(([key, value]) => {
    const sprite = matchingSprite(value);
    return sprite === null ? [] : [[key, sprite] as const];
  }));
  if (sprites.size === 0) return null;
  const replacement = shortLinkLocation(to);
  // In place: each matching string literal must appear exactly as often as the textures object holds it.
  let out = body;
  let inPlace = true;
  for (const form of new Set(sprites.values())) {
    const literal = JSON.stringify(form);
    const count = out.split(literal).length - 1;
    const expected = [...sprites.values()].filter((s) => s === form).length;
    if (count !== expected) {
      inPlace = false;
      break;
    }
    out = out.split(literal).join(JSON.stringify(replacement));
  }
  if (inPlace) return bom + out;
  // Entries are rebuilt with fromEntries: a variable called "__proto__" must stay an own key.
  const entries = Object.entries(textures).map(([key, value]) => {
    if (!sprites.has(key)) return [key, value] as const;
    return [key, typeof value === 'string' ? replacement : { ...(value as object), sprite: replacement }] as const;
  });
  const next = { ...(model as Record<string, unknown>), textures: Object.fromEntries(entries) };
  return `${bom}${JSON.stringify(next, null, 2)}\n`;
}

/** A .tessel file whose textures linked to `from` now link to `to`, or null when it has none. */
export function rewriteProjectLinks(text: string, from: TextureLink, to: TextureLink): string | null {
  let project: { textures?: unknown };
  try {
    project = JSON.parse(text) as { textures?: unknown };
  } catch {
    return null;
  }
  if (!project || !Array.isArray(project.textures)) return null;
  let changed = false;
  const textures = project.textures.map((texture: unknown) => {
    const t = texture as Partial<Texture> | null;
    if (!t || !t.link || !sameLink(t.link, from)) return texture;
    changed = true;
    return relinkedFields(t as Texture, to);
  });
  return changed ? JSON.stringify({ ...project, textures }) : null;
}

/** The fields of a texture that change when it is linked to `link`: the link and, in Minecraft documents, name and Java location. */
export function relinkedFields<T extends Pick<Texture, 'name' | 'java'>>(texture: T, link: TextureLink): T & { link: TextureLink } {
  return {
    ...texture,
    link: { namespace: link.namespace, path: link.path },
    ...(texture.java ? { name: linkName(link), java: { ...texture.java, namespace: link.namespace, folder: linkFolder(link) } } : {}),
  };
}

/** The service behind the library commands (src/texlib). Rejects with clear English messages. */
export interface TextureLibraryService {
  /** The sources in search order. */
  sources(): Promise<LibrarySource[]>;
  /** Every entry of every available source (cached; `refresh` rescans). */
  entries(opts?: { refresh?: boolean }): Promise<LibraryEntry[]>;
  /** The file a link resolves to, with its PNG as base64; null if no source has it. */
  read(link: TextureLink, opts?: { source?: string }): Promise<{ entry: LibraryEntry; data: string } | null>;
  /**
   * Writes a PNG (base64) to the location in a writable source (default: where it resolves, else the
   * project). Optionally its `.mcmeta` text. Returns the entry.
   */
  write(link: TextureLink, data: string, opts?: { source?: string; mcmeta?: string }): Promise<LibraryEntry>;
  /** Moves a texture file (and its .mcmeta) inside its source; `rewrite` also updates project models and .tessel files. */
  move(from: TextureLink, to: TextureLink, opts?: { source?: string; rewrite?: boolean }): Promise<{ entry: LibraryEntry; rewritten: string[] }>;
  reveal(link: TextureLink, opts?: { source?: string }): Promise<void>;
  /** The project's config and the project's source id (null without a project). */
  config(): Promise<{ project: string | null; config: ProjectConfig }>;
  setConfig(config: ProjectConfig): Promise<void>;
  addFolder(path: string, name?: string): Promise<LibrarySource>;
  removeFolder(id: string): Promise<void>;
  /**
   * What each document knows of each library file (see `LibraryMemory`). `move` carries it to the new
   * location. Reading or writing through the service does not change it: the commands do.
   */
  readonly memory: LibraryMemory;
}
