import { isMinecraft, MINECRAFT_ONLY } from '../formats';
import { z } from 'zod';
import { base64ImageSize } from '../imageInfo';
import { MAX_TEXTURE_SIZE, defaultMaterial, textureDataProblem } from '../materials';
import { withFaceTexture, withJavaRefs } from '../minecraft/cuboid';
import { MISSING_TEXTURE_PNG } from '../minecraft/javaImport';
import { textureLocation } from '../minecraft/javaExport';
import { resolveMaterialId, resolveObjectIds } from '../refs';
import { newId, own, uniqueName, withDoc } from '../state';
import {
  filterEntries,
  isOutdated,
  linkLocation,
  linkName,
  parseTextureLocation,
  pendingWrites,
  relinkedFields,
  resolveLink,
  sameLink,
  syncDecision,
  textureLink,
  validFolder,
  validNamespace,
  type LibraryEntry,
  type TextureLibraryService,
  type TextureLink,
} from '../textureLibrary';
import { cuboidFaces, textureSlots } from '../types';
import type { AppState, CuboidFaceName, Doc, DocState, Texture } from '../types';
import { resolveTextureId } from './cuboid';
import { replaceMaterial } from './material';
import { shownMaterials } from '../assets/model';
import { defineCommand, docState, runCommand, updateDocState, type CommandContext } from './registry';

// The texture library (core/textureLibrary.ts): browsing, importing and moving library files, and
// documents' textures linked to them. All file access goes through `services.textureLibrary`.

function library(ctx: CommandContext): TextureLibraryService {
  const service = ctx.services.textureLibrary;
  if (!service) throw new Error('The texture library is only available in the desktop app');
  return service;
}

const locationParam = z
  .string()
  .min(1)
  .describe('Resource location "namespace:folder/name" (e.g. "surf_textures:block/rock"); without a namespace the project\'s default namespace, else minecraft, is used.');

/** Parses a location with the project's default namespace. */
async function parseLocation(ctx: CommandContext, text: string): Promise<TextureLink> {
  const hasNamespace = text.includes(':') || /(^|\/)assets\//.test(text);
  const namespace = hasNamespace ? undefined : ((await library(ctx).config().catch(() => null))?.config.textures.defaultNamespace ?? undefined);
  return parseTextureLocation(text, namespace ?? 'minecraft');
}

function entrySummary(entry: LibraryEntry) {
  return {
    location: entry.location,
    source: entry.source,
    sourceKind: entry.sourceKind,
    file: entry.file,
    width: entry.width,
    height: entry.height,
    bytes: entry.size,
    modified: entry.modified,
    readOnly: entry.readOnly,
    ...(entry.animation ? { animation: entry.animation } : {}),
  };
}

/** Why a library file cannot become the image of a texture. */
export type RefusedReason = 'tooLarge' | 'notPng' | 'damaged';

/** A refused image; the message of the error a command gives for it. */
class RefusedImage extends Error {
  constructor(
    readonly reason: RefusedReason,
    message: string,
  ) {
    super(message);
  }
}

/** Size of a PNG from its header, checked against the data; a `RefusedImage` if no texture can hold it. */
function checkPng(data: string): { width: number; height: number } | RefusedImage {
  const problem = textureDataProblem('image/png', data);
  if (problem === 'signature') return new RefusedImage('notPng', 'The image is not a PNG file');
  if (problem === 'tooLarge') return new RefusedImage('tooLarge', 'The image data is too large');
  if (problem) return new RefusedImage('damaged', `The image data is ${problem === 'empty' ? 'empty' : 'not valid base64'}`);
  const size = base64ImageSize(data);
  if (!size || size.width < 1 || size.height < 1) return new RefusedImage('damaged', 'The PNG has no readable size (damaged file?)');
  if (size.width > MAX_TEXTURE_SIZE || size.height > MAX_TEXTURE_SIZE) {
    return new RefusedImage('tooLarge', `The image is ${size.width} x ${size.height} pixels; the limit of a texture is ${MAX_TEXTURE_SIZE} x ${MAX_TEXTURE_SIZE}`);
  }
  return size;
}

function pngSize(data: string): { width: number; height: number } {
  const size = checkPng(data);
  if (size instanceof RefusedImage) throw size;
  return size;
}

/**
 * For a library file that no document takes. Reading it made it the baseline, so the images that open
 * documents (and their histories) hold for it would count as painting and be written over it. `before` is
 * the baseline from before that read: once a file has been refused, a later read marks only documents
 * without history (opened since), so that what was painted in the meantime is still written.
 */
function keepFromWriting(ctx: CommandContext, link: TextureLink, before: string | undefined, data: string): void {
  const lib = library(ctx);
  for (const doc of Object.values(ctx.get().docs)) {
    if (before === data && hasHistory(doc)) continue;
    for (const state of [doc.state, ...doc.past, ...doc.future]) {
      for (const t of Object.values(state.textures)) if (sameLink(t.link, link)) lib.markOutdated(doc.id, t.id, t.data);
    }
  }
}

/** pngSize of a library file that was just read, for a command that refuses a file it cannot use. */
function fileSize(ctx: CommandContext, link: TextureLink, before: string | undefined, data: string): { width: number; height: number } {
  const size = checkPng(data);
  if (!(size instanceof RefusedImage)) return size;
  keepFromWriting(ctx, link, before, data);
  throw new RefusedImage(size.reason, `${linkLocation(link)}: ${size.message}`);
}

interface Image {
  data: string;
  width: number;
  height: number;
}

/**
 * The `animation` of a texture that takes a library file's image: the file's, else `kept`. Only a
 * vertical strip of square frames can hold one (a project with any other does not load).
 */
function animationField(file: LibraryEntry['animation'], kept: Texture['animation'], size: { width: number; height: number }): Pick<Texture, 'animation'> {
  const animation = file ? { frametime: Math.min(file.frametime, 100_000), interpolate: file.interpolate } : kept;
  return animation && size.height % size.width === 0 ? { animation } : {};
}

/**
 * Replaces a texture's image in a document's current state AND in its undo history wherever the
 * texture was linked to `link` and still had `oldData`, so undo does not bring back pixels the file no
 * longer has (states from before the link keep their own image). Not an undo
 * step of its own and does not make the document dirty. A state with paint layers is left as it is
 * when the image differs, as nothing could bring the layers back; `kept` is told about it.
 */
function replaceImage(app: AppState, docId: string, textureId: string, link: TextureLink, oldData: string, image: Image, fileAnimation: LibraryEntry['animation'], kept: () => void): AppState {
  const doc = app.docs[docId];
  // Snapshots that shared their textures still do afterwards: `sameFileContent` compares by reference.
  const swapped = new Map<DocState['textures'], DocState['textures']>();
  const swap = (state: DocState, onKept = kept): DocState => {
    const texture = own(state.textures, textureId);
    if (!texture || !sameLink(texture.link, link) || texture.data !== oldData) return state;
    if (texture.layers?.length && image.data !== oldData) {
      onKept();
      return state;
    }
    let textures = swapped.get(state.textures);
    if (!textures) {
      const { animation, ...rest } = texture;
      const next: Texture = { ...rest, ...image, ...animationField(fileAnimation, animation, image) };
      textures = { ...state.textures, [textureId]: next };
      swapped.set(state.textures, textures);
    }
    return { ...state, textures };
  };
  const savedState = doc.savedState ? { savedState: swap(doc.savedState, () => {}) } : {};
  return withDoc(app, { ...doc, ...savedState, state: swap(doc.state), past: doc.past.map((state) => swap(state)), future: doc.future.map((state) => swap(state)) });
}

/**
 * Marks what the layered states in a texture's undo history hold, for a texture whose shown image was that
 * of a file that changed: undo would bring back an image from before the change. Not redo: painting that was undone without being saved
 * is a change of its own.
 */
function markPast(lib: TextureLibraryService, doc: Doc, textureId: string, link: TextureLink): void {
  for (const state of doc.past) {
    const texture = own(state.textures, textureId);
    if (texture?.layers?.length && sameLink(texture.link, link)) lib.markOutdated(doc.id, textureId, texture.data);
  }
}

/** False for a document as it was opened: nothing in it was painted in this session. The history's length is limited, never emptied. */
const hasHistory = (doc: Doc) => doc.past.length > 0 || doc.future.length > 0;

/**
 * Leaves out (and marks as outdated) the painted textures of a document without history: an image that
 * differs from its file there may be an old one, e.g. from a project saved before the file changed.
 * Read-only files stay in, so that writing them still reports why it cannot.
 */
async function withoutOldImages(lib: TextureLibraryService, doc: Doc, textures: Texture[]): Promise<Texture[]> {
  if (hasHistory(doc)) return textures;
  const entries = await lib.entries();
  return textures.filter((t) => {
    if (!t.layers?.length || resolveLink(entries, t.link!)?.readOnly) return true;
    lib.markOutdated(doc.id, t.id, t.data);
    return false;
  });
}

/**
 * Gives a library file's new image to every open texture linked to it that still showed the old one
 * (`before`), so that saving such a texture later does not write the old image back. A texture that is
 * linked like that only in the undo or redo history counts too: undo or redo can bring it back.
 * Textures with paint layers keep the old image and are marked as outdated instead.
 */
function updateLinkedCopies(ctx: CommandContext, link: TextureLink, before: string, image: Image, animation: LibraryEntry['animation'], writer?: { docId: string; textureId: string }): void {
  const kept: { docId: string; textureId: string; shown: boolean }[] = [];
  ctx.set((app) => {
    let next = app;
    for (const doc of Object.values(app.docs)) {
      const ids = new Set<string>();
      for (const state of [doc.state, ...doc.past, ...doc.future]) {
        for (const t of Object.values(state.textures)) if (sameLink(t.link, link) && t.data === before) ids.add(t.id);
      }
      // The writer's own history keeps the older pixels, so that undoing its painting and saving writes them.
      if (doc.id === writer?.docId) ids.delete(writer.textureId);
      for (const id of ids) {
        const shown = own(doc.state.textures, id)?.data === before;
        next = replaceImage(next, doc.id, id, link, before, image, animation, () => kept.push({ docId: doc.id, textureId: id, shown }));
      }
    }
    return next;
  });
  const lib = library(ctx);
  for (const { docId, textureId, shown } of kept) {
    lib.markOutdated(docId, textureId, before);
    // A texture that shows something else holds painting of its own, which its history has too.
    if (shown) markPast(lib, ctx.get().docs[docId], textureId, link);
  }
}

export interface SyncReport {
  updated: { documentId: string; textureId: string; location: string }[];
  missing: { documentId: string; textureId: string; location: string }[];
  conflicts: { documentId: string; textureId: string; location: string }[];
  /** Linked textures with pixel changes not yet written to their file. */
  unsaved: { documentId: string; textureId: string; location: string }[];
  /** Linked textures that keep their image although their file has a different one: with paint layers, or (`reason`) a refused file. */
  outdated: { documentId: string; textureId: string; location: string; reason?: RefusedReason }[];
}

/** Brings linked textures of open documents up to date with their library files. */
export async function syncLinkedTextures(ctx: CommandContext, opts: { documentIds?: readonly string[]; locations?: readonly string[]; rescan?: boolean } = {}): Promise<SyncReport> {
  const lib = library(ctx);
  if (opts.rescan !== false) await lib.entries({ refresh: true });
  const report: SyncReport = { updated: [], missing: [], conflicts: [], unsaved: [], outdated: [] };
  const wanted = opts.locations ? new Set(opts.locations) : null;
  const files = new Map<string, Promise<(Image & { animation: LibraryEntry['animation']; readOnly: boolean }) | RefusedImage | null>>();
  const baselines = new Map<string, string | undefined>();
  const docs = Object.values(ctx.get().docs).filter((d) => !opts.documentIds || opts.documentIds.includes(d.id));
  // One unreadable file must not leave the other textures unchecked: thrown after all of them.
  let failure: { error: unknown } | null = null;
  for (const doc of docs) {
    for (const texture of Object.values(doc.state.textures)) {
      if (!texture.link) continue;
      const location = linkLocation(texture.link);
      if (wanted && !wanted.has(location)) continue;
      if (!files.has(location)) {
        baselines.set(location, lib.baseline(location));
        const link = texture.link;
        files.set(
          location,
          lib.read(link).then((file) => {
            if (!file) return null;
            // An image no document can hold is left alone: the file with it would not open again.
            const size = checkPng(file.data);
            if (size instanceof RefusedImage) {
              keepFromWriting(ctx, link, baselines.get(location), file.data);
              return size;
            }
            return { data: file.data, ...size, animation: file.entry.animation, readOnly: file.entry.readOnly };
          }),
        );
      }
      let file;
      try {
        file = await files.get(location)!;
      } catch (error) {
        failure ??= { error };
        continue;
      }
      const item = { documentId: doc.id, textureId: texture.id, location };
      if (!file) {
        report.missing.push(item);
        continue;
      }
      if (file instanceof RefusedImage) {
        report.outdated.push({ ...item, reason: file.reason });
        continue;
      }
      // Re-read: an earlier await may have let another change in.
      const current = own(ctx.get().docs[doc.id]?.state.textures ?? {}, texture.id);
      if (!current || !sameLink(current.link, texture.link)) continue;
      // Before deciding by the baseline, which by now is what the file has: the kept image would pass for a change of its own.
      if (isOutdated(lib, doc.id, current)) {
        // Its history may hold the file as it was until now, e.g. in redo after taking the library version was undone.
        const before = baselines.get(location);
        if (before !== undefined && before !== file.data) {
          let kept = false;
          const image = { data: file.data, width: file.width, height: file.height };
          ctx.set((app) => replaceImage(app, doc.id, texture.id, texture.link!, before, image, file.animation, () => (kept = true)));
          if (kept) lib.markOutdated(doc.id, texture.id, before);
        }
        report.outdated.push(item);
        continue;
      }
      let decision = syncDecision(current.data, file.data, baselines.get(location));
      // Pixels painted onto a read-only (vanilla) texture cannot be saved there: never replace them silently.
      if (decision === 'update' && file.readOnly && baselines.get(location) === undefined && current.data !== MISSING_TEXTURE_PNG) decision = 'local';
      // Painted layers that differ from the file in a just opened document are not a change of this session.
      if ((decision === 'local' || decision === 'conflict') && !file.readOnly && current.layers?.length && !hasHistory(ctx.get().docs[doc.id])) {
        lib.markOutdated(doc.id, texture.id, current.data);
        report.outdated.push(item);
        continue;
      }
      if (decision === 'update') {
        const image = { data: file.data, width: file.width, height: file.height };
        let kept = false;
        ctx.set((app) => replaceImage(app, doc.id, texture.id, texture.link!, current.data, image, file.animation, () => (kept = true)));
        if (kept) {
          lib.markOutdated(doc.id, texture.id, current.data);
          markPast(lib, ctx.get().docs[doc.id], texture.id, texture.link);
        }
        (current.layers?.length ? report.outdated : report.updated).push(item);
      } else if (decision === 'conflict') report.conflicts.push(item);
      else if (decision === 'local') report.unsaved.push(item);
    }
  }
  if (failure) throw failure.error;
  return report;
}

/** What the library files of a state's linked textures hold, as far as this session knows. */
export function linkedBaselines(lib: TextureLibraryService, state: DocState): Map<string, string | undefined> {
  const locations = Object.values(state.textures).flatMap((t) => (t.link ? [linkLocation(t.link)] : []));
  return new Map(locations.map((location) => [location, lib.baseline(location)]));
}

/**
 * Writes the linked textures of a document whose pixels changed back into their library files. A file that no
 * longer holds what `serialized` says (default: what it holds now) has newer pixels, which stay.
 */
export async function writeLinkedTextures(
  ctx: CommandContext,
  doc: Doc,
  only?: string,
  serialized?: ReadonlyMap<string, string | undefined>,
): Promise<{
  written: { textureId: string; location: string; file: string }[];
  failed: { textureId: string; location: string; error: string }[];
  skipped?: { textureId: string; location: string; reason: string }[];
}> {
  const lib = library(ctx);
  const written: { textureId: string; location: string; file: string }[] = [];
  const failed: { textureId: string; location: string; error: string }[] = [];
  const skipped: { textureId: string; location: string; reason: string }[] = [];
  const expected = serialized ?? linkedBaselines(lib, doc.state);
  // Writing an outdated image could undo what the file has now: only asking for that texture does it.
  const pending = only ? [doc.state.textures[only]].filter(Boolean) : pendingWrites(doc.state.textures, (l) => lib.baseline(l)).filter((t) => !isOutdated(lib, doc.id, t));
  let candidates = only ? pending : [];
  try {
    if (!only) candidates = await withoutOldImages(lib, doc, pending);
  } catch (error) {
    // Reported, not thrown: the save of the project file that asked for this has happened.
    for (const t of pending) failed.push({ textureId: t.id, location: linkLocation(t.link!), error: error instanceof Error ? error.message : String(error) });
  }
  for (const texture of candidates) {
    if (!texture.link) continue;
    const location = linkLocation(texture.link);
    try {
      if (texture.mimeType !== 'image/png') throw new Error('Only PNG textures can be written to the library');
      if (texture.data === MISSING_TEXTURE_PNG) throw new Error(`Texture "${texture.name}" only holds the missing-texture placeholder: it is not written over the library file`);
      const before = lib.baseline(location);
      // `doc` may be the state a project file was written from: saved or synced since then, the file stays.
      if (before !== expected.get(location)) {
        // A texture that had nothing to write then is not worth naming.
        if (texture.data !== expected.get(location)) skipped.push({ textureId: texture.id, location, reason: 'The library file has newer pixels' });
        continue;
      }
      const entry = await lib.write(texture.link, texture.data);
      // From here on its older images are its own history, to be written after an undo.
      lib.clearOutdated(doc.id, texture.id);
      written.push({ textureId: texture.id, location, file: entry.file });
      if (before !== undefined) {
        const image = { data: texture.data, width: texture.width, height: texture.height };
        updateLinkedCopies(ctx, texture.link, before, image, entry.animation, { docId: doc.id, textureId: texture.id });
      }
    } catch (error) {
      failed.push({ textureId: texture.id, location, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { written, failed, ...(skipped.length > 0 ? { skipped } : {}) };
}

/** A new texture linked to a library file (with a Java location in Minecraft documents). */
function addLinkedTexture(state: DocState, link: TextureLink, image: Image, animation: LibraryEntry['animation']): { state: DocState; id: string } {
  const id = newId();
  const minecraft = isMinecraft(state);
  const names = Object.values(state.textures).map((t) => t.name);
  const texture: Texture = {
    id,
    name: minecraft ? linkName(link) : uniqueName(names, linkName(link)),
    mimeType: 'image/png',
    ...image,
    ...animationField(animation, undefined, image),
    link,
  };
  let textures: DocState['textures'] = { ...state.textures, [id]: texture };
  if (minecraft) {
    textures = withJavaRefs({ ...state, textures });
    textures = { ...textures, [id]: relinkedFields(textures[id], link) };
  }
  return { state: { ...state, textures }, id };
}

const facesParam = z.array(z.enum(cuboidFaces)).optional().describe('Cuboid faces to assign (default: every enabled face).');

const linkTextureCommand = defineCommand({
  id: 'texture.link',
  title: 'Textur verknüpfen',
  description:
    'Link a texture of the active document to a texture library file by resource location (also "relink" / "locate" for a missing one): its image (and animation from the .png.mcmeta) is loaded from the file, it updates when the file changes, saving writes painted changes back (a texture with paint layers does not follow the file: it is outdated then, see library_refresh, and linking it to the same location again takes the file), and a Minecraft model exports it by that location (name, namespace and folder follow). Paint layers are kept when the file has the same image, else dropped.',
  params: z.object({ id: z.string().describe('Texture id or name'), location: locationParam, source: z.string().optional() }),
  async run(ctx, p) {
    const id = resolveTextureId(docState(ctx), p.id);
    const link = await parseLocation(ctx, p.location);
    await linkTexture(ctx, id, link, p.source, true);
    const texture = docState(ctx).textures[id];
    return { id, name: texture.name, location: linkLocation(link), width: texture.width, height: texture.height };
  },
});

export const libraryCommands = [
  defineCommand({
    id: 'library.sources',
    title: 'Texturbibliotheken',
    description:
      'The texture library sources in search order: the open project\'s resource pack (assets/<namespace>/textures/**), extra library folders, and the read-only vanilla textures; plus the project\'s texture config (defaultNamespace, defaultFolder from tessel.project.json). A linked texture resolves to the first source that has its file.',
    params: z.object({}),
    history: false,
    async run(ctx) {
      const lib = library(ctx);
      const [sources, config] = await Promise.all([lib.sources(), lib.config()]);
      return { sources, project: config.project, config: config.config };
    },
  }),

  defineCommand({
    id: 'library.list',
    title: 'Bibliothekstexturen auflisten',
    description:
      'List texture library files: location ("namespace:folder/name"), source, file, width, height, bytes, animation (frames, frametime from the .png.mcmeta) and readOnly. Filter by source id, namespace, folder (and below) and search (words that must all appear in the location). refresh: rescan the folders first. Paged with offset/limit; total is the number of matches.',
    params: z.object({
      source: z.string().optional(),
      namespace: z.string().optional(),
      folder: z.string().optional(),
      search: z.string().optional(),
      refresh: z.boolean().default(false),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(1000).default(200),
    }),
    history: false,
    async run(ctx, p) {
      const all = await library(ctx).entries({ refresh: p.refresh });
      const matches = filterEntries(all, p);
      return { total: matches.length, entries: matches.slice(p.offset, p.offset + p.limit).map(entrySummary) };
    },
  }),

  defineCommand({
    id: 'library.get_config',
    title: 'Projekt-Texturkonfiguration',
    description: `The open project's texture config (tessel.project.json at the project root, shared through git): defaultNamespace (e.g. "surf_textures") and defaultFolder (e.g. "block") for new library textures. project is null without an open project.`,
    params: z.object({}),
    history: false,
    async run(ctx) {
      return library(ctx).config();
    },
  }),

  defineCommand({
    id: 'library.set_config',
    title: 'Standard-Namespace setzen',
    description:
      'Change the open project\'s texture config in tessel.project.json (other keys of the file are kept): defaultNamespace ([a-z0-9_.-], null = none) and defaultFolder (e.g. "block", "" = directly under textures/). Locations given without a namespace then use defaultNamespace.',
    params: z.object({ defaultNamespace: z.string().nullable().optional(), defaultFolder: z.string().optional() }),
    history: false,
    async run(ctx, p) {
      const lib = library(ctx);
      const { project, config } = await lib.config();
      if (!project) throw new Error('No project is open: open or add a project in the Projects panel first');
      if (p.defaultNamespace && !validNamespace(p.defaultNamespace)) throw new Error(`"${p.defaultNamespace}" is not a valid namespace (only a-z, 0-9, _ . -)`);
      const folder = p.defaultFolder?.replace(/^\/+|\/+$/g, '');
      if (folder !== undefined && !validFolder(folder)) throw new Error(`"${p.defaultFolder}" is not a valid folder (only a-z, 0-9, _ . - /)`);
      const next = {
        textures: {
          defaultNamespace: p.defaultNamespace === undefined ? config.textures.defaultNamespace : p.defaultNamespace || null,
          defaultFolder: folder ?? config.textures.defaultFolder,
        },
      };
      await lib.setConfig(next);
      return { project, config: next };
    },
  }),

  defineCommand({
    id: 'library.add_folder',
    title: 'Bibliotheksordner hinzufügen',
    description: 'Add an extra texture library folder (an absolute path to a resource pack folder that has assets/<namespace>/textures, or to an assets folder). It is searched after the project and before vanilla.',
    params: z.object({ path: z.string().min(1), name: z.string().optional() }),
    history: false,
    async run(ctx, p) {
      const source = await library(ctx).addFolder(p.path, p.name);
      return { source };
    },
  }),

  defineCommand({
    id: 'library.remove_folder',
    title: 'Bibliotheksordner entfernen',
    description: 'Forget an extra texture library folder (by source id "folder:<id>"); its files stay on disk.',
    params: z.object({ id: z.string().min(1) }),
    history: false,
    async run(ctx, p) {
      await library(ctx).removeFolder(p.id);
      return { removed: p.id };
    },
  }),

  defineCommand({
    id: 'library.import',
    title: 'In Bibliothek importieren',
    description:
      'Write a PNG into the texture library as assets/<namespace>/textures/<folder>/<name>.png (default: the open project, its default namespace and folder). data: the PNG as base64 without a data: prefix; mcmeta: optional .png.mcmeta text for an animation. Refuses to overwrite an existing file unless overwrite is true; open textures linked to an overwritten file that showed it unchanged take the new image (not an undo step); ones with paint layers keep their image and layers and are reported as outdated (see library_refresh). With link: a texture id of the active document, that texture is linked to the new file as one undo step (texture.link; paint layers are kept when the file has the same image). Returns the entry.',
    params: z.object({
      name: z.string().min(1).describe('File name without .png, e.g. "rock" (lower-cased).'),
      data: z.string().min(1),
      namespace: z.string().optional(),
      folder: z.string().optional(),
      mcmeta: z.string().optional(),
      source: z.string().optional().describe('Writable source id (default: the project).'),
      overwrite: z.boolean().default(false),
      link: z.string().optional(),
    }),
    history: false,
    async run(ctx, p) {
      const lib = library(ctx);
      const size = pngSize(p.data);
      const { config } = await lib.config();
      const namespace = p.namespace ?? config.textures.defaultNamespace ?? 'minecraft';
      const folder = p.folder ?? config.textures.defaultFolder;
      const name = p.name.replace(/\.png$/i, '').trim().toLowerCase().replace(/\s+/g, '_');
      const link = parseTextureLocation(`${namespace}:${folder ? `${folder.replace(/^\/+|\/+$/g, '')}/` : ''}${name}`);
      if (!p.overwrite) {
        const existing = (await lib.entries()).find((e) => e.location === linkLocation(link) && (!p.source || e.source === p.source) && !e.readOnly);
        if (existing) throw new Error(`The library already has ${linkLocation(link)} (${existing.file}); pass overwrite: true to replace it`);
      }
      // Before writing: a wrong id must not leave a file behind.
      const docId = ctx.get().activeDocId;
      const id = p.link ? resolveTextureId(docState(ctx), p.link) : null;
      let before = lib.baseline(linkLocation(link));
      if (before === undefined && p.overwrite) {
        // Not read in this session: linked textures may still show the file about to be replaced.
        const old = await lib.read(link, { source: p.source });
        if (old && !old.entry.readOnly && (!p.source || old.entry.source === p.source)) before = old.data;
      }
      const entry = await lib.write(link, p.data, { source: p.source, mcmeta: p.mcmeta });
      if (before !== undefined) {
        // Importing what the linked texture itself holds is that texture saving (see updateLinkedCopies).
        const linked = id ? own(ctx.get().docs[docId]?.state.textures ?? {}, id) : undefined;
        const writer = linked && sameLink(linked.link, link) && linked.data === p.data ? { docId, textureId: linked.id } : undefined;
        if (writer) lib.clearOutdated(writer.docId, writer.textureId);
        updateLinkedCopies(ctx, link, before, { data: p.data, ...size }, entry.animation, writer);
      }
      // Importing is not undoable, linking is: run it as a command of its own.
      if (id) await runCommand(linkTextureCommand, ctx, { id, location: linkLocation(link), source: entry.source });
      return { entry: entrySummary(entry) };
    },
  }),

  defineCommand({
    id: 'library.move',
    title: 'Bibliothekstextur verschieben',
    description:
      'Rename or move a texture file inside its library source (its .png.mcmeta moves along). Open documents that link to it are relinked (an undo step in each), and with rewrite (default true) the project\'s model JSON files (assets/*/models/**) and .tessel files that refer to it are updated on disk too. Returns the new entry and the rewritten files.',
    params: z.object({ from: locationParam, to: locationParam, rewrite: z.boolean().default(true) }),
    async run(ctx, p) {
      const lib = library(ctx);
      const from = await parseLocation(ctx, p.from);
      const to = await parseLocation(ctx, p.to);
      if (sameLink(from, to)) throw new Error('The new location is the same as the old one');
      const result = await lib.move(from, to, { rewrite: p.rewrite });
      let relinked = 0;
      ctx.set((app) => {
        let next = app;
        for (const doc of Object.values(app.docs)) {
          const moved = Object.values(doc.state.textures).filter((t) => sameLink(t.link, from));
          if (moved.length === 0) continue;
          const textures = { ...doc.state.textures };
          for (const t of moved) textures[t.id] = relinkedFields(t, to);
          relinked += moved.length;
          next = withDoc(next, { ...doc, state: { ...doc.state, textures } });
        }
        return next;
      });
      return { entry: entrySummary(result.entry), relinkedTextures: relinked, rewrittenFiles: result.rewritten };
    },
  }),

  defineCommand({
    id: 'library.reveal',
    title: 'Im Explorer zeigen',
    description: 'Show a library texture file in the system file manager.',
    params: z.object({ location: locationParam, source: z.string().optional() }),
    history: false,
    async run(ctx, p) {
      await library(ctx).reveal(await parseLocation(ctx, p.location), { source: p.source });
      return { ok: true };
    },
  }),

  defineCommand({
    id: 'library.refresh',
    title: 'Bibliothek aktualisieren',
    description:
      'Rescan the texture library and bring linked textures of all open documents up to date with their files (not an undo step). A texture whose pixels were changed in Tessel and not yet saved keeps them (unsaved); if its file changed too it is reported as a conflict (saving overwrites the file). No texture takes a file that is not a PNG, is damaged or is too large for a document: it is reported as outdated with reason notPng, damaged or tooLarge. A texture with paint layers is never replaced: it keeps its image and layers and is reported as outdated when the file has a different image (also one in a just opened document, which may be unsaved painting or an old image). Saving the document does not write an outdated texture; texture_link with its own location takes the library version (an undo step that drops the layers), library_save_texture writes its image to the file, and painting on it and saving overwrites the file too. Returns { updated, missing, conflicts, unsaved, outdated }.',
    params: z.object({ locations: z.array(z.string()).optional(), documentIds: z.array(z.string()).optional() }),
    history: false,
    async run(ctx, p) {
      return syncLinkedTextures(ctx, { locations: p.locations, documentIds: p.documentIds });
    },
  }),

  defineCommand({
    id: 'library.save_texture',
    title: 'Textur in Bibliothek speichern',
    description:
      'Write a linked texture of the active document (as it is now, e.g. after painting) back into its library PNG. Saving the document does this automatically for every linked texture with changed pixels, except outdated ones (see library_refresh), which this command writes over the file. Vanilla textures are read-only: import a copy into the project instead (library_import with link).',
    params: z.object({ id: z.string().describe('Texture id or name') }),
    history: false,
    async run(ctx, p) {
      const doc = ctx.get().docs[ctx.get().activeDocId];
      const id = resolveTextureId(doc.state, p.id);
      if (!doc.state.textures[id].link) throw new Error(`Texture "${doc.state.textures[id].name}" is not linked to the library`);
      const result = await writeLinkedTextures(ctx, doc, id);
      if (result.failed.length > 0) throw new Error(result.failed[0].error);
      return result.written[0];
    },
  }),

  defineCommand({
    id: 'library.save_textures',
    title: 'Geänderte Bibliothekstexturen speichern',
    description: 'Write every linked texture of the active document whose pixels changed back into its library PNG. Outdated textures (paint layers and a different image than the file has, see library_refresh) are skipped. Returns { written, failed }.',
    params: z.object({}),
    history: false,
    async run(ctx) {
      return writeLinkedTextures(ctx, ctx.get().docs[ctx.get().activeDocId]);
    },
  }),

  defineCommand({
    id: 'library.link_all',
    title: 'Texturen mit Bibliothek verknüpfen',
    description:
      'Link every texture of the active Minecraft document that has a resource location but no link to the library file at that location, loading its image from there. Textures whose file is not in the library are linked too when they only hold the missing-texture placeholder (they then show as missing with a locate action). A file that is not a PNG, is damaged or is too large is not linked; the others still are. Returns { linked, missing, refused: [{ id, name, location, reason }] }.',
    params: z.object({}),
    formats: MINECRAFT_ONLY,
    async run(ctx) {
      const lib = library(ctx);
      const entries = await lib.entries();
      const linked: string[] = [];
      const missing: string[] = [];
      const refused: { id: string; name: string; location: string; reason: RefusedReason }[] = [];
      for (const texture of Object.values(docState(ctx).textures)) {
        if (texture.link) continue;
        const link = textureLink(texture);
        if (!link) continue;
        const found = entries.some((e) => e.location === linkLocation(link));
        if (found) {
          try {
            await linkTexture(ctx, texture.id, link, undefined, false);
            linked.push(texture.id);
          } catch (error) {
            if (!(error instanceof RefusedImage)) throw error;
            refused.push({ id: texture.id, name: texture.name, location: linkLocation(link), reason: error.reason });
          }
        } else if (texture.data === MISSING_TEXTURE_PNG) {
          updateDocState(ctx, (s) => ({ ...s, textures: { ...s.textures, [texture.id]: { ...s.textures[texture.id], link } } }));
          missing.push(texture.id);
        }
      }
      return { linked, missing, refused };
    },
  }),

  linkTextureCommand,

  defineCommand({
    id: 'texture.unlink',
    title: 'Verknüpfung lösen',
    description: 'Unlink a texture from its library file: the image as it is now stays embedded in the document and no longer follows the file. In Minecraft documents its resource location stays as it is.',
    params: z.object({ id: z.string().describe('Texture id or name') }),
    run(ctx, p) {
      const id = resolveTextureId(docState(ctx), p.id);
      const texture = docState(ctx).textures[id];
      if (!texture.link) throw new Error(`Texture "${texture.name}" is not linked`);
      updateDocState(ctx, (s) => {
        const { link: _link, ...rest } = s.textures[id];
        return { ...s, textures: { ...s.textures, [id]: rest } };
      });
      return { id, embedded: true, location: textureLocation(docState(ctx).textures[id]) };
    },
  }),

  defineCommand({
    id: 'texture.add_from_library',
    title: 'Bibliothekstextur hinzufügen',
    description:
      'Add a texture library file to the active document as a LINKED texture, animated if the file has a .png.mcmeta (an existing texture linked to the same location is reused) and optionally assign it. Minecraft documents: objects = cuboid elements whose faces get it (faces, default every enabled face). Free documents: objects get it in their material\'s slot (default baseColor; objects without a material get a new one; on a placed asset every part\'s material does, parts without one get the new one as an override), or give materialId. Returns { id, name, location, reused }.',
    params: z.object({
      location: locationParam,
      source: z.string().optional(),
      objects: z.array(z.string()).optional().describe('Object ids or names to assign the texture to.'),
      faces: facesParam,
      materialId: z.string().optional().describe('Free documents: material id or name whose slot gets the texture.'),
      slot: z.enum(textureSlots).default('baseColor'),
    }),
    async run(ctx, p) {
      const lib = library(ctx);
      const link = await parseLocation(ctx, p.location);
      let id = Object.values(docState(ctx).textures).find((t) => sameLink(t.link, link))?.id;
      const reused = !!id;
      if (!id) {
        const before = lib.baseline(linkLocation(link));
        const file = await lib.read(link, { source: p.source });
        if (!file) throw new Error(`The texture library has no ${linkLocation(link)} (see library_list)`);
        const size = fileSize(ctx, link, before, file.data);
        let added = '';
        updateDocState(ctx, (s) => {
          const result = addLinkedTexture(s, link, { data: file.data, ...size }, file.entry.animation);
          added = result.id;
          return result.state;
        });
        id = added;
      }
      const textureId = id;
      if (p.objects || p.materialId) assignTexture(ctx, textureId, p.objects, p.faces, p.materialId, p.slot);
      const texture = docState(ctx).textures[textureId];
      return { id: textureId, name: texture.name, location: linkLocation(link), reused };
    },
  }),
];

/** Links a texture to a library file and loads its image. */
async function linkTexture(ctx: CommandContext, id: string, link: TextureLink, source: string | undefined, required: boolean): Promise<void> {
  const before = library(ctx).baseline(linkLocation(link));
  const file = await library(ctx).read(link, { source });
  if (!file) {
    if (required) throw new Error(`The texture library has no ${linkLocation(link)} (see library_list)`);
    return;
  }
  const size = fileSize(ctx, link, before, file.data);
  updateDocState(ctx, (s) => {
    const texture = own(s.textures, id);
    if (!texture) return s;
    const { layers, animation, ...rest } = texture;
    // Layers and the texture's own animation only fit the image they were made for.
    const same = texture.data === file.data;
    const next: Texture = {
      ...rest,
      mimeType: 'image/png',
      data: file.data,
      ...size,
      ...(layers && same && texture.mimeType === 'image/png' ? { layers } : {}),
      ...animationField(file.entry.animation, same ? animation : undefined, size),
    };
    return { ...s, textures: { ...s.textures, [id]: relinkedFields(next, link) } };
  });
}

function assignTexture(ctx: CommandContext, textureId: string, objects: readonly string[] | undefined, faces: readonly CuboidFaceName[] | undefined, materialId: string | undefined, slot: (typeof textureSlots)[number]): void {
  const state = docState(ctx);
  if (isMinecraft(state)) {
    if (!objects) return;
    const ids = resolveObjectIds(state, objects);
    updateDocState(ctx, (s) => {
      const nextObjects = { ...s.objects };
      for (const objectId of ids) {
        const cuboid = s.objects[objectId]?.cuboid;
        if (!cuboid) continue;
        const nextFaces = { ...cuboid.faces };
        for (const face of faces ?? cuboidFaces.filter((f) => cuboid.faces[f].enabled)) nextFaces[face] = withFaceTexture(nextFaces[face], textureId);
        nextObjects[objectId] = { ...s.objects[objectId], cuboid: { ...cuboid, faces: nextFaces } };
      }
      if (!s.java || s.java.particle !== null || s.java.textureRefs?.particle !== undefined) return { ...s, objects: nextObjects };
      // The first texture of a model is also its particle, as Minecraft needs one.
      return { ...s, objects: nextObjects, java: { ...s.java, particle: textureId } };
    });
    return;
  }
  if (materialId !== undefined) {
    const mid = resolveMaterialId(state, materialId);
    updateDocState(ctx, (s) => ({ ...s, materials: { ...s.materials, [mid]: { ...s.materials[mid], maps: { ...s.materials[mid].maps, [slot]: textureId } } } }));
  }
  if (!objects) return;
  const ids = resolveObjectIds(state, objects);
  updateDocState(ctx, (s) => {
    const materials = { ...s.materials };
    const nextObjects = { ...s.objects };
    const created = new Map<string, string>();
    for (const objectId of ids) {
      const obj = s.objects[objectId];
      // A placed asset shows one material per part; each gets the texture.
      const shown = shownMaterials(s, obj);
      for (const mid of shown) {
        const existing = mid && own(materials, mid);
        if (existing) materials[existing.id] = { ...existing, maps: { ...existing.maps, [slot]: textureId } };
      }
      if (!shown.includes(null)) continue;
      // Objects (and parts) without a material share one new material per texture.
      let mid = created.get(textureId);
      if (!mid) {
        mid = newId();
        const name = uniqueName(Object.values(materials).map((m) => m.name), s.textures[textureId].name);
        materials[mid] = { ...defaultMaterial, id: mid, name, maps: { [slot]: textureId } };
        created.set(textureId, mid);
      }
      nextObjects[objectId] = replaceMaterial(s, obj, null, mid);
    }
    return { ...s, materials, objects: nextObjects };
  });
}
