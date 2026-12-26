// Reading model files from disk for the import commands (implemented by src/bridge/javaModels.ts in the app,
// by fakes in tests). Kept free of I/O so the commands stay testable.
import type { JavaModelSourceService } from './minecraft/parents';
import type { JavaImage } from './types';

export const modelFileExtensions = ['json', 'bbmodel'] as const;
export type ModelFileKind = (typeof modelFileExtensions)[number];

/** `json` or `bbmodel` for a path with one of those extensions, else null. */
export function modelFileKind(path: string): ModelFileKind | null {
  const ext = path.split('.').pop()?.toLowerCase();
  return ext === 'json' || ext === 'bbmodel' ? ext : null;
}

/** Why a factory sidecar is not opened as a model, for callers that do not name the file. */
export const FACTORY_SIDECAR_REASON = 'the machine data of a factory model, which Tessel no longer supports';

/** For a `<model>.factory.json` path (any case): the file name of the model it belongs to, else null. */
export function factoryModelName(path: string): string | null {
  const match = /^(.*)\.factory\.json$/i.exec(path.split(/[\\/]/).pop()!);
  return match ? `${match[1]}.json` : null;
}

/**
 * The error for a `<model>.factory.json` (any case), the machine data that stood next to a factory model; null
 * for every other file name. The backend refuses the same names with the same text.
 */
export function factorySidecarByName(path: string): string | null {
  const model = factoryModelName(path);
  return model === null ? null : `"${path}" is ${FACTORY_SIDECAR_REASON}. Open the model "${model}" instead.`;
}

/** Keys of block/item models and item definitions: JSON with one of them is never taken for a factory sidecar. */
const MODEL_KEYS = ['parent', 'elements', 'textures', 'display', 'texture_size', 'ambientocclusion', 'gui_light', 'model'];

/** Whether JSON text is a factory sidecar, for content whose file name is not known. */
export function looksLikeFactorySidecar(json: string): boolean {
  try {
    const raw = JSON.parse(json.replace(/^\uFEFF/, '')) as Record<string, unknown> | null;
    if (typeof raw !== 'object' || raw === null || typeof raw.schema_version !== 'number') return false;
    const machine = typeof raw.machine === 'object' && raw.machine !== null;
    return (machine || Array.isArray(raw.ports)) && !MODEL_KEYS.some((key) => Object.hasOwn(raw, key));
  } catch {
    return false;
  }
}

/** Why a Minecraft item definition (assets/<ns>/items/<id>.json) is not opened, and what to open instead. */
export const ITEM_DEFINITION_REASON = 'a Minecraft item definition, which Tessel does not support';
export const ITEM_DEFINITION_HINT = 'Open the model it names (in assets/<namespace>/models) instead.';

/**
 * Whether JSON text is an item definition: a "model" object with a "type" and none of the keys of a block or
 * item model.
 */
export function looksLikeItemDefinition(json: string): boolean {
  try {
    const raw = JSON.parse(json.replace(/^\uFEFF/, '')) as Record<string, unknown> | null;
    if (typeof raw !== 'object' || raw === null) return false;
    const model = raw.model as { type?: unknown } | null | undefined;
    return typeof model?.type === 'string' && !MODEL_KEYS.some((key) => key !== 'model' && Object.hasOwn(raw, key));
  } catch {
    return false;
  }
}

export interface ModelFileService extends JavaModelSourceService {
  /** Absolute paths of the .json and .bbmodel files in a folder (and its subfolders when `recursive`). */
  list(folder: string, recursive: boolean): Promise<string[]>;
  /** A Java model with the images of its own textures found in its resource pack (keyed by location as written). */
  readJava(path: string): Promise<{ json: string; images: Record<string, JavaImage> }>;
  /** A Blockbench project with the images of textures that are not embedded but found on disk (keyed by texture index). */
  readBbmodel(path: string): Promise<{ text: string; images: Record<number, JavaImage> }>;
  /** Writes a .tessel or .json file; refuses to replace an existing file unless `overwrite`. */
  write(path: string, text: string, overwrite: boolean): Promise<void>;
}

/** Path helpers that work for both Windows and POSIX paths. */
export function splitPath(path: string): { dir: string; stem: string; ext: string; sep: string } {
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : path.includes('\\') ? '\\' : '/';
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const dir = cut >= 0 ? path.slice(0, cut) : '';
  const file = cut >= 0 ? path.slice(cut + 1) : path;
  const dot = file.lastIndexOf('.');
  return { dir, stem: dot > 0 ? file.slice(0, dot) : file, ext: dot > 0 ? file.slice(dot + 1) : '', sep };
}

/** `path` relative to `root` (both absolute, same style), or null if it is not inside it. Separators become '/'. */
export function relativePath(root: string, path: string): string | null {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const r = norm(root);
  const p = norm(path);
  const caseless = /^[a-z]:/i.test(r);
  const head = p.slice(0, r.length);
  if (!(caseless ? head.toLowerCase() === r.toLowerCase() : head === r) || p[r.length] !== '/') return null;
  return p.slice(r.length + 1);
}

/**
 * An absolute path spelled one way, for comparing: '/' as the separator, no ".", ".." or repeated
 * separators. A drive ("C:") or share ("//host/share") stays, and ".." does not climb above it. The verbatim
 * and device prefixes of Windows ("\\?\C:", "\\.\C:", "\\?\UNC\host") are dropped.
 */
export function normalisePath(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/^\/\/[?.]\/UNC\//i, '//').replace(/^\/\/[?.]\/(?=[a-z]:)/i, '');
  const prefix = /^(\/\/[^/]+\/+[^/]+|[a-z]:|)/i.exec(slashed)![0];
  const parts: string[] = [];
  for (const part of slashed.slice(prefix.length).split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '' && part !== '.') parts.push(part);
  }
  const root = prefix.startsWith('//') ? `//${prefix.split('/').filter(Boolean).join('/')}` : prefix;
  return parts.length === 0 && root.startsWith('//') ? root : `${root}/${parts.join('/')}`;
}

/** Joins an absolute folder and a '/'-separated relative path in the folder's style. */
export function joinPath(folder: string, rel: string): string {
  const sep = folder.includes('\\') ? '\\' : '/';
  return `${folder.replace(/[\\/]+$/, '')}${sep}${rel.split('/').join(sep)}`;
}
