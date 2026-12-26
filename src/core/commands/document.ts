import { z } from 'zod';
import { reportDropped } from '../droppedData';
import { parseProject, serializeProject } from '../project';
import { writeLinkedTextures, type SkipCode } from './library';
import { docFormat } from '../formats';
import { defaultRenderSettings, mergeRenderSettings, renderSettingsPatchShape, type RenderSettingsPatch } from '../render';
import { currentHistoryIndex, englishHistoryLabel, gotoHistory, historyEntries } from '../history';
import { defaultJavaSettings, textureSizeSchema } from '../minecraft/schema';
import { forgetRevisions, rememberRevision, revisionOf, sameFileContent } from '../savedState';
import { isJavaVersion, javaVersions } from '../minecraft/versions';
import { DEFAULT_DOC_NAME, activeDoc, addDoc, createDoc, emptyDocState, own, uniqueName, withDoc } from '../state';
import { clearLscmCache } from '../mesh/lscmCache';
import { docFormats } from '../types';
import type { AppState, Doc, DocState } from '../types';
import { defineCommand, type CommandContext } from './registry';
import { DOCUMENT_ID_HINT } from './targeting';

function requireDoc(app: AppState, id: string | undefined): Doc {
  const doc = own(app.docs, id ?? app.activeDocId);
  if (!doc) throw new Error(`Document "${id}" does not exist`);
  return doc;
}

function docNames(app: AppState): string[] {
  return Object.values(app.docs).map((d) => d.name);
}

function docSummary(app: AppState, doc: Doc) {
  return {
    id: doc.id,
    name: doc.name,
    filePath: doc.filePath,
    dirty: doc.dirty,
    active: doc.id === app.activeDocId,
    format: docFormat(doc.state),
    objectCount: doc.state.order.length,
    ...(doc.locked ? { locked: true } : {}),
  };
}

/** Adds the document as a new tab; `activate: false` leaves the visible tab as it is; `locked` locks it for the agent. */
function open(ctx: CommandContext, doc: Doc, activate: boolean, locked?: boolean) {
  const added: Doc = locked ? { ...doc, locked: { by: 'agent', since: Date.now() } } : doc;
  ctx.set((app) => {
    const next = addDoc(app, added);
    return activate ? next : { ...next, activeDocId: app.activeDocId };
  });
  return { id: doc.id, name: doc.name, active: activate, ...(locked ? { locked: true } : {}) };
}

/** `locked` of document.new / document.load (file_open). */
export const lockedParam = z
  .boolean()
  .default(false)
  .describe(
    'true: lock the document for you while you work in it. The tab shows a lock and "wird vom Agenten bearbeitet", and closing it in the editor (also Ctrl+W) asks the user first, showing your running batch, so a batch is not cut off by an accidental close. Unlock with document_lock { locked: false } when you are done.',
  );

const activateParam = z
  .boolean()
  .default(true)
  .describe(
    'true: switch the visible tab to the new document. false: add it as a tab in the background and leave the user where they are - then pass the returned id as "documentId" to every tool that should work in it.',
  );

const docIdParam = z.string().optional().describe('Document id. Defaults to the active document.');

/** A Minecraft resource name from a document name: lower case, [a-z0-9._-], spaces as underscores. */
export function modelFileName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9._-]/g, '');
  return cleaned || 'model';
}

export const documentCommands = [
  defineCommand({
    id: 'document.new',
    title: 'Neues Modell',
    description:
      'Create a new empty document (model) in a new tab, as a free 3D model or (format) a Minecraft Java block/item model. Returns { id, name, active, format }: id is the document id, to be used as "documentId" of other tools. By default the visible tab switches to it; with activate: false it is created in the background, so that you do not pull the user away from what they are looking at - you can still build in it and take screenshots of it by passing its id as documentId on every call.',
    params: z.object({
      name: z.string().min(1).default(DEFAULT_DOC_NAME),
      activate: activateParam,
      locked: lockedParam,
      format: z
        .enum(docFormats)
        .default('free')
        .describe(
          'Kind of document. "free": a general 3D model (meshes, modifiers, materials, animation) - the default. "minecraft_java": a Minecraft Java block/item model made of cuboid elements (cuboid_* and minecraft_* tools; exported as model .json). The format cannot be changed later.',
        ),
      fileName: z.string().min(1).optional().describe('minecraft_java only: model file name without .json. Default: the document name in lower case.'),
      parent: z.string().default('').describe('minecraft_java only: parent model, e.g. "block/block" or "item/generated". Default: none.'),
      ambientOcclusion: z.boolean().default(true).describe('minecraft_java only.'),
      textureSize: textureSizeSchema.default([16, 16]).describe('minecraft_java only: UV size [width, height] in pixels (texture_size).'),
      version: z
        .string()
        .default(javaVersions[javaVersions.length - 1].id)
        .describe(`minecraft_java only: target Minecraft Java version, one of ${javaVersions.map((v) => v.id).join(', ')}.`),
      render: z
        .object({ environment: renderSettingsPatchShape.environment, sun: renderSettingsPatchShape.sun, output: renderSettingsPatchShape.output })
        .optional()
        .describe('Render settings the document starts with (same fields as render_set_settings; only environment, sun and output). Default: the default render settings.'),
    }),
    run(ctx, p) {
      const name = uniqueName(docNames(ctx.get()), p.name);
      const render = p.render ? mergeRenderSettings(defaultRenderSettings, p.render as RenderSettingsPatch) : undefined;
      // No check for settings that cannot work together: the start has no background, so jpeg is always fine.
      const start: DocState = render ? { ...emptyDocState, render } : emptyDocState;
      if (p.format === 'free') return { ...open(ctx, createDoc(name, start), p.activate, p.locked), format: p.format };
      if (!isJavaVersion(p.version)) throw new Error(`Unknown Minecraft Java version "${p.version}". Known: ${javaVersions.map((v) => v.id).join(', ')}`);
      const java = defaultJavaSettings({
        version: p.version,
        fileName: p.fileName ?? modelFileName(name),
        parent: p.parent,
        ambientOcclusion: p.ambientOcclusion,
        textureSize: p.textureSize,
      });
      const state: DocState = { ...start, format: p.format, java };
      return { ...open(ctx, createDoc(name, state), p.activate, p.locked), format: p.format };
    },
  }),

  defineCommand({
    id: 'document.list',
    title: 'Dokumente auflisten',
    description: `List all open documents (tabs) in tab order: id, name, filePath (null if never saved), dirty (has unsaved changes), active (the visible tab), format ("free" or "minecraft_java": which tools work in it, see the tool descriptions) and objectCount (the number of scene objects in the document; groups, materials and textures are not counted). Use an id from here as "documentId" of other tools. ${DOCUMENT_ID_HINT}`,
    params: z.object({}),
    run(ctx) {
      const app = ctx.get();
      return { documents: app.docOrder.map((id) => docSummary(app, app.docs[id])) };
    },
  }),

  defineCommand({
    id: 'document.switch',
    title: 'Dokument wechseln',
    description:
      'Switch the visible tab to another open document. This changes what the user is looking at; to work in a document without that, leave the tab alone and pass its id as "documentId" to the other tools.',
    params: z.object({ id: z.string() }),
    run(ctx, p) {
      const doc = requireDoc(ctx.get(), p.id);
      ctx.set((app) => ({ ...app, activeDocId: doc.id }));
      return { id: doc.id, name: doc.name };
    },
  }),

  defineCommand({
    id: 'document.close',
    title: 'Dokument schließen',
    description:
      'Close a document tab. Unsaved changes are discarded, so save first if they matter, or pass onlySaved. Closing the last tab opens a new empty document.',
    params: z.object({ id: docIdParam, onlySaved: z.boolean().optional().describe('Refuse instead of closing a document with unsaved changes.') }),
    run(ctx, p) {
      const doc = requireDoc(ctx.get(), p.id);
      if (p.onlySaved && doc.dirty) throw new Error(`"${doc.name}" has unsaved changes and was not closed`);
      ctx.set((app) => {
        const docs = { ...app.docs };
        delete docs[doc.id];
        const index = app.docOrder.indexOf(doc.id);
        const docOrder = app.docOrder.filter((id) => id !== doc.id);
        if (docOrder.length === 0) return addDoc({ ...app, docs, docOrder }, createDoc(DEFAULT_DOC_NAME));
        const activeDocId =
          app.activeDocId === doc.id ? docOrder[Math.min(index, docOrder.length - 1)] : app.activeDocId;
        return { ...app, docs, docOrder, activeDocId };
      });
      forgetRevisions(doc.id);
      // The kept conformal flattening may be that of this document's mesh: do not hold on to it.
      clearLscmCache();
      return { closed: doc.id, activeDocId: ctx.get().activeDocId };
    },
  }),

  defineCommand({
    id: 'document.rename',
    title: 'Dokument umbenennen',
    description: 'Rename a document.',
    params: z.object({ id: docIdParam, name: z.string().min(1) }),
    run(ctx, p) {
      const doc = requireDoc(ctx.get(), p.id);
      ctx.set((app) => withDoc(app, { ...app.docs[doc.id], name: p.name, dirty: true }));
      return { id: doc.id, name: p.name };
    },
  }),

  defineCommand({
    id: 'document.serialize',
    internal: true,
    title: 'Dokument serialisieren',
    description:
      'Return a document as Tessel project JSON text, with a revision token for exactly this state: pass it to document_mark_saved after writing the text to a file. Usually you want the file_save tool instead, which does all of this.',
    params: z.object({
      id: docIdParam,
      compact: z.boolean().default(false).describe('Meshes and instance transforms as base64 typed arrays (what saved files use; much smaller). document.load reads both forms.'),
    }),
    run(ctx, p) {
      const doc = requireDoc(ctx.get(), p.id);
      const json = serializeProject(doc, { compact: p.compact });
      const revision = rememberRevision(doc.id, doc.state);
      return { id: doc.id, name: doc.name, filePath: doc.filePath, json, revision };
    },
  }),

  defineCommand({
    id: 'document.load',
    title: 'Dokument laden',
    description:
      'Open Tessel project JSON text as a new document tab. Usually you want the file_open tool instead, which reads a file from disk. Returns { id, name, active }; with activate: false the tab opens in the background and the visible tab stays (use the id as "documentId"). A file with data this version no longer supports opens without it and the answer lists what was dropped in `warnings`; saving the document removes that data from the file for good.',
    params: z.object({
      json: z.string(),
      name: z.string().min(1).optional(),
      filePath: z.string().optional().describe('The file the text was read from: the document counts as saved there.'),
      unsaved: z.boolean().default(false).describe('true: the document opens with unsaved changes, also if filePath is given (the file may not have this content).'),
      activate: activateParam,
      locked: lockedParam,
    }),
    run(ctx, p) {
      const project = parseProject(p.json);
      const doc = createDoc(p.name ?? project.name, project.state, p.filePath ?? null);
      const loaded = p.unsaved ? { ...doc, dirty: true } : p.filePath ? { ...doc, savedState: doc.state } : doc;
      const opened = open(ctx, loaded, p.activate, p.locked);
      return { ...opened, ...reportDropped(ctx.services, project.dropped, { name: opened.name, rewritesFile: true }) };
    },
  }),

  defineCommand({
    id: 'document.lock',
    internal: true,
    title: 'Dokument sperren',
    description:
      'Lock (locked: true) or unlock a document for your work as an agent. A locked tab shows a lock and "wird vom Agenten bearbeitet"; closing it in the editor (button, middle click, Ctrl+W) asks the user first and names your running batch. Closing it with document_close still works. Lock documents you build in with long batches; unlock them when done. `note` is shown with the lock.',
    params: z.object({ id: docIdParam, locked: z.boolean().default(true), note: z.string().max(200).optional() }),
    history: false,
    run(ctx, p) {
      const doc = requireDoc(ctx.get(), p.id);
      ctx.set((app) => {
        const current = app.docs[doc.id];
        const { locked: _old, ...rest } = current;
        return withDoc(app, p.locked ? { ...rest, locked: { by: 'agent', since: current.locked?.since ?? Date.now(), ...(p.note ? { note: p.note } : {}) } } : rest);
      });
      return { id: doc.id, locked: p.locked };
    },
  }),

  defineCommand({
    id: 'document.mark_saved',
    internal: true,
    title: 'Als gespeichert markieren',
    description:
      'Mark a document as saved and remember its file path. Called after the project file was written. With the revision of document_serialize the document only counts as saved if it still has the serialized content; otherwise it stays unsaved (path and name are taken over either way). The result has unsavedChanges: true if the document stays unsaved. Linked textures whose pixels changed are written back into their texture library files; the result lists them under library { written, failed, skipped }. skipped (only present if not empty) names the textures, as { textureId, location, reason, code, file }, that were not written because the library file has pixels the document did not load or write itself (code "differs"), is refused ("refused"), a second texture was written to the same file ("sameFile"), or a library source is unavailable ("sourceUnavailable"). The save that skipped painting of its own leaves the document unsaved and lists those textures under unsavedTextures ({ textureId, location, code }, code as in skipped); this is not a change made while saving, so saving again does not help: every later save keeps the document unsaved and lists them again for as long as the texture shows that image, until the image is written with library_save_texture (which writes such a texture anyway), is replaced by the library version, or is changed. Exception, code "sourceUnavailable": reconnect the library source and save again; do not use library_save_texture for it, that would write the image into the project instead of the library file. The project file holds the painting, but the library file replaces it the next time the file is opened unless it was written. A revision that is not known (any more) writes no library file and leaves the document unsaved.',
    params: z.object({
      id: docIdParam,
      filePath: z.string().optional().describe('The file that was written. The editor only saves to paths ending in .tessel; for any other it asks for a new one.'),
      name: z.string().min(1).optional(),
      revision: z.string().optional().describe('The revision document_serialize returned with the text that was written.'),
    }),
    history: false,
    async run(ctx, p) {
      const doc = requireDoc(ctx.get(), p.id);
      // What is in the file. Undefined for a revision that is not known (any more): then nothing counts as saved.
      const revision = p.revision === undefined ? undefined : revisionOf(p.revision, doc.id);
      const inFile = p.revision === undefined ? doc.state : revision?.state;
      // Saving a document also saves the library files of its linked textures (e.g. after painting), but never over a file it does not know.
      // Not for a revision that is not known (any more): the current pixels are not what the file holds, so nothing is written; the document stays unsaved and its next save writes them.
      const writes = ctx.services.textureLibrary && inFile ? await writeLinkedTextures(ctx, doc, { snapshot: inFile }) : null;
      // The saved state as the library writes left it: other textures on a file that was written show its new image, as the document does.
      const saved = inFile && writes ? writes.state : inFile;
      const library = writes && { written: writes.written, failed: writes.failed, ...(writes.skipped ? { skipped: writes.skipped } : {}) };
      let unsavedChanges = false;
      let unsavedTextures: { textureId: string; location: string; code: SkipCode }[] = [];
      ctx.set((app) => {
        const current = own(app.docs, doc.id);
        if (!current) return app;
        // Paint that was not written because the file has pixels the document does not know, and is still shown.
        unsavedTextures = (writes?.unsaved ?? []).flatMap(({ textureId, code }) => {
          const texture = own(current.state.textures, textureId);
          const location = (writes?.skipped?.find((s) => s.textureId === textureId) ?? writes?.failed.find((f) => f.textureId === textureId))?.location;
          return texture !== undefined && location !== undefined && texture.data === saved?.textures[textureId]?.data ? [{ textureId, location, code }] : [];
        });
        // Compared now: the document may have changed since serializing, also while the textures were written.
        unsavedChanges = !saved || !sameFileContent(saved, current.state) || unsavedTextures.length > 0;
        return withDoc(app, {
          ...current,
          dirty: unsavedChanges,
          savedState: saved,
          filePath: p.filePath ?? current.filePath,
          name: p.name ?? current.name,
        });
      });
      const listed = library && [library.written, library.failed, library.skipped ?? []].some((list) => list.length > 0);
      return {
        ok: true,
        ...(unsavedChanges ? { unsavedChanges } : {}),
        ...(unsavedTextures.length > 0 ? { unsavedTextures } : {}),
        ...(listed ? { library } : {}),
      };
    },
  }),

  defineCommand({
    id: 'history.undo',
    title: 'Rückgängig',
    description: 'Undo the last change of the active document.',
    params: z.object({}),
    history: false,
    run(ctx) {
      const doc = activeDoc(ctx.get());
      if (doc.past.length === 0) return { undone: false };
      ctx.set((app) => withDoc(app, gotoHistory(doc, doc.past.length - 1)));
      return { undone: true };
    },
  }),

  defineCommand({
    id: 'history.redo',
    title: 'Wiederholen',
    description: 'Redo the last undone change of the active document.',
    params: z.object({}),
    history: false,
    run(ctx) {
      const doc = activeDoc(ctx.get());
      if (doc.future.length === 0) return { redone: false };
      ctx.set((app) => withDoc(app, gotoHistory(doc, doc.past.length + 1)));
      return { redone: true };
    },
  }),

  defineCommand({
    id: 'history.list',
    title: 'Verlauf auflisten',
    description:
      'List the undo history of the active document, oldest first: index 0 is the document as it was created or opened (or the oldest step still kept), then one entry per change. ' +
      'Each entry has its index, a label (the command and, where there is one, the object it changed), the command id, the time and whether it is the current state; entries after the current one are undone and are dropped by the next change. Use history_goto to jump to an entry.',
    params: z.object({}),
    history: false,
    run(ctx) {
      const doc = activeDoc(ctx.get());
      return {
        documentId: doc.id,
        current: currentHistoryIndex(doc),
        entries: historyEntries(doc).map((entry) => ({
          index: entry.index,
          label: englishHistoryLabel(entry.step),
          command: entry.step.command,
          ...(entry.step.detail === undefined ? {} : { detail: entry.step.detail }),
          time: new Date(entry.step.time).toISOString(),
          current: entry.current,
          undone: entry.undone,
        })),
      };
    },
  }),

  defineCommand({
    id: 'history.goto',
    title: 'Zu Verlaufsschritt springen',
    description:
      "Jump to an entry of the active document's undo history (index from history_list): undoes or redoes as many steps as needed in one go. The entries after it stay redoable until the next change.",
    params: z.object({ index: z.number().int().min(0).describe('Index of the history entry (history_list).') }),
    history: false,
    run(ctx, p) {
      const doc = activeDoc(ctx.get());
      const from = currentHistoryIndex(doc);
      const moved = gotoHistory(doc, p.index);
      if (moved !== doc) ctx.set((app) => withDoc(app, moved));
      return { index: p.index, previous: from, undone: Math.max(0, from - p.index), redone: Math.max(0, p.index - from) };
    },
  }),
];
