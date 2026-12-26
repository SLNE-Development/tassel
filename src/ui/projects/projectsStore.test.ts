// The Projects panel's actions against a fake desktop side: what is written where, and what the editor does with it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../../app/store';
import { createAppState, withDoc } from '../../core/state';
import { getT } from '../../i18n';
import { toastManager } from '../toast';
import { filesForCommit } from './projectModel';

const ROOT = 'C:\\Teams\\survival';
let files: Record<string, string>;
let writeError: string | null;
/** What a pull or a branch switch does to the files. */
let onGit: () => void;
let onFetch: () => void | Promise<void>;
/** Runs before a file is read. */
let onRead: () => unknown;
/** The changed files git reports. */
let changed: { path: string; status: string; staged: boolean }[];
/** Why loading the GitHub account fails, or null. */
let accountError: string | null;
/** Runs before the GitHub account is answered; a throw fails the load. */
let onAccount: () => unknown;
/** Runs before a folder listing is answered. */
let onList: (dir: string) => unknown;
let calls: { command: string; args: Record<string, unknown> }[];
/** Modification times of the files by absolute path (missing: not known). */
let times: Record<string, number>;

const project = { id: 'p1', name: 'Survival', path: ROOT, remote: 'https://github.com/team/survival.git', exists: true, isRepo: true, branch: 'main' };

function listDir(dir: string) {
  const prefix = dir ? `${dir}/` : '';
  const names = new Map<string, 'dir' | 'file'>();
  for (const path of Object.keys(files)) {
    if (!path.startsWith(prefix)) continue;
    const [name, ...rest] = path.slice(prefix.length).split('/');
    names.set(name, rest.length ? 'dir' : 'file');
  }
  return [...names].map(([name, kind]) => ({ name, path: prefix + name, kind, size: 0, modified: 0 }));
}

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    calls.push({ command, args });
    switch (command) {
      case 'project_list':
        return [project];
      case 'project_list_dir':
        await onList(args.dir as string);
        return listDir(args.dir as string);
      case 'project_read_text': {
        await onRead();
        const text = files[args.path as string];
        if (text === undefined) throw 'Could not open the file';
        return text;
      }
      case 'git_fetch':
        await onFetch();
        return 'main';
      case 'git_pull_apply':
        await onGit();
        return { result: 'fast-forward', branch: 'main', commit: 'def' };
      case 'git_switch_branch':
        onGit();
        return args.branch;
      case 'read_java_model_file':
        return { json: files[(args.path as string).slice(ROOT.length + 1).replace(/\\/g, '/')], images: {} };
      case 'project_write_text':
        // Like the desktop side: without overwrite an existing file is refused, errors arrive as plain strings.
        if (args.overwrite === false && (args.path as string) in files) throw `file-exists: "${args.path as string}" already exists`;
        if (writeError) throw writeError;
        files[args.path as string] = args.contents as string;
        return `${ROOT}\\${(args.path as string).replace(/\//g, '\\')}`;
      case 'project_move': {
        const from = args.from as string;
        const to = args.to as string;
        for (const path of Object.keys(files)) {
          if (path === from || path.startsWith(`${from}/`)) {
            files[to + path.slice(from.length)] = files[path];
            delete files[path];
          }
        }
        return to;
      }
      case 'git_status':
        return { isRepo: true, branch: 'main', detached: false, upstream: 'origin/main', ahead: 0, behind: 0, remote: project.remote, state: 'clean', files: changed };
      case 'github_account':
        await onAccount();
        if (accountError) throw accountError;
        return { configured: true, clientId: 'id', clientIdFromSettings: false, tokenRejected: false, user: null };
      case 'project_file_times':
        return (args.paths as string[]).map((path) => times[path] ?? null);
      case 'mcp_respond':
        return undefined;
      case 'git_commit':
        return { commit: 'abc', branch: 'main', files: 2 };
      default:
        throw new Error(`unexpected command ${command}`);
    }
  },
}));
/** What the user picks in the save dialog. */
let pickedPath: string | null = null;
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => null, save: async () => pickedPath }));

const store = await import('./projectsStore');
const { exportFile, saveProject } = await import('../../bridge/files');
const { buildManifest, handleCall } = await import('../../bridge/mcp');
const { services } = await import('../../app/store');
const { createModelFileService } = await import('../../bridge/javaModels');
const { registerModelFileOpeners } = await import('../modelImport/modelImportActions');
services.modelFiles = createModelFileService();
const { useProjects } = store;

const doc = () => useApp.getState().docs[useApp.getState().activeDocId];

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  files = { 'models/chair.tessel': '' };
  calls = [];
  times = {};
  writeError = null;
  changed = [];
  accountError = null;
  onAccount = () => undefined;
  onGit = () => undefined;
  onFetch = () => undefined;
  onRead = () => undefined;
  onList = () => undefined;
  useProjects.setState({ projects: [], activeId: null, entries: {}, expanded: new Set(), selected: null, status: null, busy: null, replace: null, unsaved: null });
  // A real document file, so that opening it works.
  files['models/chair.tessel'] = ((await execute('document.serialize', {})) as { json: string }).json;
  await store.loadProjects();
});

const gitCalls = () => calls.filter((c) => c.command === 'git_pull_apply' || c.command === 'git_switch_branch');
/** A teammate's version of the chair: another object than the one added here. */
async function remoteVersion(): Promise<string> {
  const own = useApp.getState().activeDocId;
  await execute('document.new', {});
  await execute('scene.add_primitive', { type: 'uv_sphere' });
  const { json } = (await execute('document.serialize', {})) as { json: string };
  await execute('document.close', {});
  await execute('document.switch', { id: own });
  return json;
}
async function openChair(edit: boolean): Promise<string> {
  await store.openEntry('models/chair.tessel');
  if (edit) await execute('scene.add_primitive', { type: 'cube' });
  return doc().id;
}
const objects = (id: string) => useApp.getState().docs[id]!.state.order.length;

describe('git operations and open documents', () => {
  let notices: { title?: unknown; description?: unknown }[];
  beforeEach(() => {
    notices = [];
    vi.spyOn(toastManager, 'add').mockImplementation((toast) => {
      notices.push(toast);
      return '';
    });
  });
  const unlinkNotices = () => notices.filter((n) => n.title === getT().projects.unlinkedTitle);

  it('asks before a pull or a branch switch with unsaved documents, and does nothing on cancel', async () => {
    await openChair(true);
    await store.pull();
    expect(gitCalls()).toEqual([]);
    expect(useProjects.getState().unsaved).toMatchObject({ names: ['chair'] });
    useProjects.setState({ unsaved: null });
    await store.switchBranch('other');
    expect(gitCalls()).toEqual([]);
    await store.continueGit();
    expect(gitCalls().map((c) => c.args)).toEqual([{ projectId: 'p1', branch: 'other' }]);
  });

  it('unlinks an unsaved document whose file the pull changed, so saving cannot overwrite it', async () => {
    const id = await openChair(true);
    const remote = await remoteVersion();
    onGit = () => (files['models/chair.tessel'] = remote);
    await store.pull();
    await store.continueGit();
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
    expect(objects(id)).toBe(1);
    expect(files['models/chair.tessel']).toBe(remote);
    expect(unlinkNotices()).toHaveLength(1);
    expect(unlinkNotices()[0]!.description).toContain('chair');
  });

  it('unlinks an unsaved document whose file is gone on the other branch', async () => {
    const id = await openChair(true);
    onGit = () => delete files['models/chair.tessel'];
    await store.switchBranch('other');
    await store.continueGit();
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
  });

  it('keeps an unsaved document tied to a file the pull did not touch', async () => {
    const id = await openChair(true);
    await store.pull();
    await store.continueGit();
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: `${ROOT}\\models\\chair.tessel`, dirty: true });
    expect(unlinkNotices()).toEqual([]);
  });

  it('reloads a document without unsaved changes', async () => {
    const id = await openChair(false);
    const remote = await remoteVersion();
    onGit = () => (files['models/chair.tessel'] = remote);
    await store.pull();
    expect(useApp.getState().docs[id]).toBeUndefined();
    expect(doc()).toMatchObject({ filePath: `${ROOT}\\models\\chair.tessel`, dirty: false });
  });

  it('keeps the remembered time of a reloaded document current, so saving it later does not ask', async () => {
    const { changedOnDisk } = await import('../../bridge/fileTimes');
    const path = `${ROOT}\\models\\chair.tessel`;
    times[path] = 100;
    const id = await openChair(false);
    expect(await changedOnDisk(id, path)).toBe(false);
    const remote = await remoteVersion();
    onGit = () => {
      files['models/chair.tessel'] = remote;
      times[path] = 200;
    };
    await store.pull();
    expect(doc().id).not.toBe(id);
    expect(await changedOnDisk(doc().id, path)).toBe(false);
    // Somebody changes the file again afterwards: that is a change.
    times[path] = 300;
    expect(await changedOnDisk(doc().id, path)).toBe(true);
  });

  const ITEM = 'items/sword.json';
  for (const [name, path, content] of [
    ['is not a .tessel project', ITEM, '{"model":{}}'],
    ['can no longer be loaded', 'models/chair.tessel', '<<<<<<< conflict'],
  ] as const) {
    it(`detaches a saved document whose changed file ${name}`, async () => {
      const id = await openChair(false);
      files[path] ??= '{}';
      useApp.setState(withDoc(useApp.getState(), { ...useApp.getState().docs[id]!, filePath: `${ROOT}\\${path.replace('/', '\\')}` }));
      onGit = () => (files[path] = content);
      await store.pull();
      expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
      expect(unlinkNotices()).toHaveLength(1);
    });
  }

  it('leaves a saved document of another format alone if its file did not change', async () => {
    const id = await openChair(false);
    files[ITEM] = '{}';
    useApp.setState(withDoc(useApp.getState(), { ...useApp.getState().docs[id]!, filePath: `${ROOT}\\items\\sword.json` }));
    await store.switchBranch('other');
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: `${ROOT}\\items\\sword.json`, dirty: false });
  });

  it('detaches unsaved documents before it reloads any other', async () => {
    files['models/table.tessel'] = files['models/chair.tessel']!;
    await store.openEntry('models/table.tessel');
    const id = await openChair(true);
    const remote = await remoteVersion();
    let pathWhileLoading: string | null | undefined;
    onGit = () => {
      files['models/chair.tessel'] = remote;
      files['models/table.tessel'] = remote;
      const count = Object.keys(useApp.getState().docs).length;
      const stop = useApp.subscribe((app) => {
        if (Object.keys(app.docs).length === count) return;
        stop();
        pathWhileLoading = app.docs[id]!.filePath;
      });
    };
    await store.pull();
    await store.continueGit();
    expect(pathWhileLoading).toBeNull();
  });

  it('keeps edits made while the pull is reloading', async () => {
    const id = await openChair(false);
    const remote = await remoteVersion();
    onGit = () => {
      files['models/chair.tessel'] = remote;
      // The next read is the one after the pull: the user edits while it runs.
      onRead = async () => {
        onRead = () => undefined;
        await execute('scene.add_primitive', { type: 'cube' });
      };
    };
    await store.pull();
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
    expect(objects(id)).toBe(1);
  });

  it('does not close a document that got edits while its new version was loading', async () => {
    const id = await openChair(false);
    const remote = await remoteVersion();
    onGit = () => {
      files['models/chair.tessel'] = remote;
      const count = Object.keys(useApp.getState().docs).length;
      const stop = useApp.subscribe((app) => {
        if (Object.keys(app.docs).length === count) return;
        stop();
        useApp.setState(withDoc(app, { ...app.docs[id]!, dirty: true }));
      });
    };
    await store.pull();
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
  });

  it('unlinks changed unsaved documents when the pull fails after writing', async () => {
    const id = await openChair(true);
    const remote = await remoteVersion();
    onGit = () => {
      files['models/chair.tessel'] = remote;
      throw 'merge failed';
    };
    await store.pull();
    await store.continueGit();
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
  });

  it('treats an unsaved document as changed if its file could not be read before', async () => {
    const id = await openChair(true);
    onRead = () => {
      onRead = () => undefined;
      throw 'file is busy';
    };
    await store.pull();
    await store.continueGit();
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
  });
});

describe('git and file tools of AI clients', () => {
  // The project as the backend names it: it need not be the one the panel shows.
  const target = { id: 'p1', name: 'Survival', path: ROOT };
  const CHAIR = `${ROOT}\\models\\chair.tessel`;
  let notices: { title?: unknown; description?: unknown }[];
  beforeEach(() => {
    notices = [];
    vi.spyOn(toastManager, 'add').mockImplementation((toast) => (notices.push(toast), ''));
    // The panel was never opened: the handlers must not depend on what it has loaded.
    useProjects.setState({ projects: [], activeId: null, entries: {}, status: null });
  });
  const openDocument = async (edit: boolean) => {
    const json = files['models/chair.tessel']!;
    const opened = (await execute('document.load', { json, filePath: CHAIR, name: 'chair' })) as { id: string };
    if (edit) await execute('scene.add_primitive', { type: 'cube' });
    return opened.id;
  };

  for (const action of ['pull', 'branch'] as const) {
    it(`refuses a ${action} with unsaved documents and names them`, async () => {
      const id = await openDocument(true);
      await expect(store.agentGit({ project: target, action, branch: 'other' })).rejects.toThrow(new RegExp(`chair \\(${id}\\).*continueWithUnsaved`));
      expect(gitCalls()).toEqual([]);
      expect(useApp.getState().docs[id]).toMatchObject({ filePath: CHAIR, dirty: true });
      expect(useProjects.getState()).toMatchObject({ busy: null, unsaved: null });
    });
  }

  it('pulls on request with unsaved documents, keeping their content detached, with the notices of the panel', async () => {
    const id = await openDocument(true);
    const remote = await remoteVersion();
    onGit = () => (files['models/chair.tessel'] = remote);
    const answer = await store.agentGit({ project: target, action: 'pull', continueWithUnsaved: true });
    expect(answer).toMatchObject({ result: { result: 'fast-forward' }, documents: { reloaded: [], detached: [{ id, name: 'chair' }] } });
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
    expect(objects(id)).toBe(1);
    expect(notices.map((n) => n.description)).toContain(getT().projects.unlinkedText(['chair']));
    expect(notices.map((n) => n.title)).toContain(getT().projects.pulled['fast-forward']);
  });

  it('switches the branch and reports the new id of a reloaded document, which stays locked', async () => {
    const id = await openDocument(false);
    await execute('document.lock', { id });
    const remote = await remoteVersion();
    onGit = () => (files['models/chair.tessel'] = remote);
    const answer = await store.agentGit({ project: target, action: 'branch', branch: 'other' });
    const fresh = useApp.getState().activeDocId;
    expect(fresh).not.toBe(id);
    expect(answer).toMatchObject({ result: 'other', documents: { reloaded: [{ previousId: id, id: fresh, name: 'chair' }], detached: [] } });
    expect(useApp.getState().docs[fresh]!.locked).toBeTruthy();
  });

  it('names the detached documents when the pull fails after writing', async () => {
    await openDocument(true);
    const remote = await remoteVersion();
    onGit = () => {
      files['models/chair.tessel'] = remote;
      throw 'merge failed';
    };
    await expect(store.agentGit({ project: target, action: 'pull', continueWithUnsaved: true })).rejects.toThrow(/merge failed.*chair/);
    expect(useProjects.getState().busy).toBeNull();
  });

  it('is reached by the backend over the bridge, but is no tool of its own', async () => {
    await handleCall({ requestId: 'r1', command: 'projects.agent_git', params: { project: target, action: 'pull' } });
    expect(calls.find((c) => c.command === 'mcp_respond')?.args).toMatchObject({ requestId: 'r1', ok: true, result: { result: { result: 'fast-forward' } } });
    expect(buildManifest().map((entry) => entry.id)).not.toContain('projects.agent_git');
  });

  for (const spelled of ['models\\..\\models\\chair.tessel', '\\models\\chair.tessel']) {
    for (const [prefix, label] of [['', spelled], ['\\\\?\\', `verbatim ${spelled}`]]) {
      it(`follows a document opened as ${label}`, async () => {
        const id = await openDocument(true);
        useApp.setState(withDoc(useApp.getState(), { ...useApp.getState().docs[id]!, filePath: `${prefix}${ROOT}\\${spelled}` }));
        await expect(store.agentGit({ project: target, action: 'pull' })).rejects.toThrow(/unsaved changes: chair/);
        const remote = await remoteVersion();
        onGit = () => (files['models/chair.tessel'] = remote);
        await store.agentGit({ project: target, action: 'pull', continueWithUnsaved: true });
        expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
      });
    }
  }

  it('keeps an edit that was queued while the document was reloaded', async () => {
    const id = await openDocument(false);
    const remote = await remoteVersion();
    let edit: Promise<unknown> | undefined;
    onGit = () => {
      files['models/chair.tessel'] = remote;
      const count = Object.keys(useApp.getState().docs).length;
      const stop = useApp.subscribe((app) => {
        if (Object.keys(app.docs).length === count) return;
        stop();
        // After the loading command has its place in the queue, before the old tab is closed.
        queueMicrotask(() => (edit = execute('scene.add_primitive', { type: 'cube' }, { documentId: id })));
      });
    };
    const answer = await store.agentGit({ project: target, action: 'pull' });
    await edit;
    expect(useApp.getState().docs[id]).toMatchObject({ filePath: null, dirty: true });
    expect(objects(id)).toBe(1);
    expect(answer.documents.detached).toEqual([{ id, name: 'chair' }]);
  });

  it('says how to save a Minecraft model that has unsaved changes', async () => {
    const id = await openDocument(true);
    useApp.setState(withDoc(useApp.getState(), { ...useApp.getState().docs[id]!, filePath: `${ROOT}\\items\\sword.json` }));
    await expect(store.agentGit({ project: target, action: 'pull' })).rejects.toThrow(/\.json.*file_export.*continueWithUnsaved/);
  });

  it('does not let anything be saved into a project while its files are being rewritten', async () => {
    const id = await openDocument(false);
    const written = `${ROOT}\\models\\chair.tessel`;
    let during: unknown[] = [];
    onGit = () => {
      const attempt = (run: () => unknown) => {
        try {
          run();
          return null;
        } catch (error) {
          return String(error);
        }
      };
      during = [
        attempt(() => store.assertNotRewriting([written])),
        attempt(() => store.agentBeforeWrite({ paths: [`\\\\?\\${written}`] })),
        attempt(() => store.assertNotRewriting(['C:\\elsewhere\\chair.tessel'])),
      ];
    };
    await store.agentGit({ project: target, action: 'pull' });
    expect(during).toEqual([expect.stringContaining(getT().projects.rewriting), expect.stringContaining('pull or branch switch'), null]);
    expect(() => store.assertNotRewriting([written])).not.toThrow();
    expect(useApp.getState().docs[id]).toBeUndefined();
  });

  describe('the download of a pull', () => {
    const written = () => `${ROOT}\\models\\chair.tessel`;
    const refused = () => {
      try {
        store.assertNotRewriting([written()]);
        return false;
      } catch {
        return true;
      }
    };

    it('keeps saving possible while it downloads, but not while the files are applied', async () => {
      await openDocument(false);
      let state: { fetch?: [boolean, string | null]; apply?: [boolean, string | null] } = {};
      onFetch = () => void (state.fetch = [refused(), useProjects.getState().busy]);
      onGit = () => void (state.apply = [refused(), useProjects.getState().busy]);
      await store.agentGit({ project: target, action: 'pull' });
      expect(state).toEqual({ fetch: [false, 'pull'], apply: [true, 'pull'] });
      expect(calls.map((c) => c.command).filter((c) => c === 'git_fetch' || c === 'git_pull_apply')).toEqual(['git_fetch', 'git_pull_apply']);
      expect(calls.find((c) => c.command === 'git_pull_apply')?.args).toEqual({ projectId: 'p1', branch: 'main' });
      expect(refused()).toBe(false);
      expect(useProjects.getState().busy).toBeNull();
    });

    it('works the same from the panel', async () => {
      await store.loadProjects();
      await store.selectProject(project.id);
      await openChair(false);
      let during: [boolean, string | null] | null = null;
      onFetch = () => void (during = [refused(), useProjects.getState().busy]);
      await store.pull();
      expect(during).toEqual([false, 'pull']);
      expect(calls.some((c) => c.command === 'git_pull_apply')).toBe(true);
    });

    it('reports a failed download, applies nothing and leaves nothing locked', async () => {
      await openDocument(false);
      onFetch = () => {
        throw 'GitHub refused access';
      };
      await expect(store.agentGit({ project: target, action: 'pull' })).rejects.toThrow('GitHub refused access');
      expect(calls.some((c) => c.command === 'git_pull_apply')).toBe(false);
      expect(refused()).toBe(false);
      expect(useProjects.getState().busy).toBeNull();
    });

    it('releases the lock when applying fails', async () => {
      await openDocument(false);
      onGit = () => {
        throw 'Cannot pull: uncommitted changes';
      };
      await expect(store.agentGit({ project: target, action: 'pull' })).rejects.toThrow('uncommitted changes');
      expect(refused()).toBe(false);
      expect(useProjects.getState().busy).toBeNull();
    });
  });

  it('stops the editor\'s own save and model export during a pull', async () => {
    await openDocument(false);
    let attempts: PromiseSettledResult<unknown>[] = [];
    onGit = async () => {
      pickedPath = `${ROOT}\\items\\sword.json`;
      attempts = await Promise.allSettled([saveProject(), exportFile('json')]);
    };
    await execute('document.new', { format: 'minecraft_java' });
    await store.agentGit({ project: target, action: 'pull' });
    expect(attempts.map((a) => (a.status === 'rejected' ? String(a.reason) : a.status))).toEqual([
      expect.stringContaining(getT().projects.rewriting),
      expect.stringContaining(getT().projects.rewriting),
    ]);
    expect(calls.filter((c) => c.command === 'write_text_file')).toEqual([]);
  });

  it('refuses while another git operation runs', async () => {
    useProjects.setState({ busy: 'push' });
    await expect(store.agentGit({ project: target, action: 'pull' })).rejects.toThrow(/another git operation/);
    expect(gitCalls()).toEqual([]);
  });

  it('detaches the other tabs of a file that a tool wrote, not the one that wrote it', async () => {
    const other = await openDocument(true);
    await execute('document.new', {});
    const writer = useApp.getState().activeDocId;
    useApp.setState(withDoc(useApp.getState(), { ...useApp.getState().docs[writer]!, filePath: CHAIR }));
    const answer = store.agentFilesReplaced({ paths: [`${ROOT}\\Models\\chair.tessel`], writerId: writer });
    expect(answer).toEqual({ detached: [{ id: other, name: 'chair' }] });
    expect(useApp.getState().docs[other]).toMatchObject({ filePath: null, dirty: true });
    expect(useApp.getState().docs[writer]!.filePath).toBe(CHAIR);
    expect(notices.map((n) => n.description)).toContain(getT().projects.replacedText(['chair']));
  });
});

describe('projects panel', () => {
  it('marks the tree from one git status per refresh, also in folders opened later', async () => {
    const mark = (dir: string, path: string) => useProjects.getState().entries[dir]!.find((e) => e.path === path)?.git;
    changed = [{ path: 'models/chair.tessel', status: 'new', staged: false }];
    calls = [];
    await store.refreshTree();
    expect(mark('', 'models')).toBe('new');
    await store.toggleDir('models');
    expect(mark('models', 'models/chair.tessel')).toBe('new');
    expect(calls.filter((c) => c.command === 'git_status')).toHaveLength(1);
    changed = [];
    await store.refreshTree();
    expect([mark('', 'models'), mark('models', 'models/chair.tessel')]).toEqual([undefined, undefined]);
  });

  it('keeps why the GitHub account could not be loaded, until it loads', async () => {
    accountError = 'Could not reach GitHub';
    await store.loadAccount();
    expect(useProjects.getState()).toMatchObject({ account: null, accountError: 'Could not reach GitHub' });
    accountError = null;
    await store.loadAccount();
    expect(useProjects.getState()).toMatchObject({ account: { user: null }, accountError: null });
  });

  it('takes the GitHub account and its error from the newest load only', async () => {
    for (const olderFails of [true, false]) {
      let finishOlder = () => {};
      onAccount = () =>
        new Promise<void>((resolve, reject) => {
          finishOlder = olderFails ? () => reject('Could not reach GitHub') : resolve;
          onAccount = () => undefined;
        });
      const older = store.loadAccount();
      accountError = olderFails ? null : 'Credential store locked';
      await store.loadAccount();
      const newest = { account: useProjects.getState().account, accountError: useProjects.getState().accountError };
      expect(newest.accountError).toBe(accountError);
      accountError = null;
      finishOlder();
      await older;
      expect(useProjects.getState()).toMatchObject(newest);
      expect(newest.account === null).toBe(!olderFails);
    }
  });

  it('keeps a notice after cloning a repository that uses Git LFS', async () => {
    const add = vi.spyOn(toastManager, 'add').mockReturnValue('');
    await store.adoptProject({ ...project, lfs: false });
    expect(add).not.toHaveBeenCalled();
    await store.adoptProject({ ...project, lfs: true });
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: getT().projects.lfsTitle, timeout: 0 }));
    add.mockRestore();
  });

  it('selects the first project and loads its tree and git status', () => {
    expect(useProjects.getState().activeId).toBe('p1');
    expect(useProjects.getState().entries['']!.map((e) => e.path)).toEqual(['models']);
    expect(useProjects.getState().status?.branch).toBe('main');
  });

  it('names the library textures a save into the project skipped, like Ctrl+S, instead of only "saved"', async () => {
    const { FakeLibrary, png } = await import('../../core/libraryTesting');
    const { resetLibraryNotices } = await import('../library/libraryNotices');
    resetLibraryNotices();
    const location = 'surf_textures:block/rock';
    const lib = new FakeLibrary();
    lib.put(location, png(16, 16, 1));
    services.textureLibrary = lib;
    const toasts: { title?: unknown; description?: unknown }[] = [];
    const spy = vi.spyOn(toastManager, 'add').mockImplementation((toast) => (toasts.push(toast), ''));
    try {
      const { id } = (await execute('texture.add_from_library', { location })) as { id: string };
      await execute('document.mark_saved', { filePath: `${ROOT}\\models\\Lamp.tessel` });
      lib.put(location, png(16, 16, 5));
      useApp.setState((app) => {
        const current = app.docs[app.activeDocId];
        const texture = { ...current.state.textures[id], data: png(16, 16, 3) };
        return { docs: { ...app.docs, [current.id]: { ...current, dirty: true, state: { ...current.state, textures: { ...current.state.textures, [id]: texture } } } } };
      });
      expect(await store.saveIntoProject('models', 'Lamp')).toBe(true);
      const t = getT();
      expect(toasts.map((n) => n.title)).toContain(t.library.notWrittenTitle);
      expect(toasts.map((n) => n.title)).toContain(t.toasts.savedStillUnsaved);
      expect(toasts.map((n) => n.title)).not.toContain(t.toasts.saved);
      expect(doc().dirty).toBe(true);
    } finally {
      spy.mockRestore();
      services.textureLibrary = undefined;
    }
  });

  it('saves the active document into the project and keeps it tied to the file', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    expect(await store.saveIntoProject('models/props', 'Lamp')).toBe(true);
    expect(JSON.parse(files['models/props/Lamp.tessel']!)).toBeTruthy();
    expect(doc().filePath).toBe(`${ROOT}\\models\\props\\Lamp.tessel`);
    expect(doc().name).toBe('Lamp');
    expect(doc().dirty).toBe(false);
    expect(useProjects.getState().expanded.has('models/props')).toBe(true);
  });

  it('keeps both folders open when the second is expanded while the first still loads', async () => {
    files['d1/a.json'] = '{}';
    files['d2/b.json'] = '{}';
    await Promise.all([store.toggleDir('d1'), store.toggleDir('d2')]);
    expect([...useProjects.getState().expanded].sort()).toEqual(['d1', 'd2']);
  });

  it('drops a folder listing that arrives after the project was switched', async () => {
    let answer = () => {};
    onList = (dir) => (dir === 'models' ? new Promise<void>((resolve) => (answer = resolve)) : undefined);
    const toggled = store.toggleDir('models');
    await store.selectProject(null);
    answer();
    await toggled;
    expect(useProjects.getState().entries).toEqual({});
    expect([...useProjects.getState().expanded]).toEqual([]);
  });

  it('asks before replacing an existing file and writes the document it asked about', async () => {
    const before = files['models/chair.tessel'];
    await execute('scene.add_primitive', { type: 'cube' });
    const asked = doc().id;
    expect(await store.saveIntoProject('models', 'chair')).toBe(false);
    expect(files['models/chair.tessel']).toBe(before);
    expect(useProjects.getState().replace).toMatchObject({ path: 'models/chair.tessel', docId: asked });

    await execute('document.new', {});
    await store.confirmReplace();
    expect(JSON.parse(files['models/chair.tessel']!).objects).toHaveLength(1);
    expect(useApp.getState().docs[asked]).toMatchObject({ filePath: `${ROOT}\\models\\chair.tessel`, dirty: false });
    expect(useProjects.getState().replace).toBeNull();
  });

  for (const edit of [false, true]) {
    it(`detaches another ${edit ? 'unsaved' : 'saved'} tab of the file that was replaced`, async () => {
      const notices: { description?: unknown }[] = [];
      const spy = vi.spyOn(toastManager, 'add').mockImplementation((toast) => (notices.push(toast), ''));
      const other = await openChair(edit);
      await execute('document.new', {});
      await execute('scene.add_primitive', { type: 'uv_sphere' });
      const written = doc().id;
      // Another letter case: the same file on Windows.
      useApp.setState(withDoc(useApp.getState(), { ...useApp.getState().docs[other]!, filePath: `${ROOT}\\Models\\Chair.tessel` }));
      expect(await store.saveIntoProject('models', 'chair')).toBe(false);
      await store.confirmReplace();
      expect(useApp.getState().docs[other]).toMatchObject({ filePath: null, dirty: true });
      expect(notices.map((n) => n.description)).toContain(getT().projects.replacedText(['chair']));
      await store.openEntry('models/chair.tessel');
      expect(useApp.getState().activeDocId).toBe(written);
      spy.mockRestore();
    });
  }

  it('keeps folders opened during a refresh filled, and closed ones closed', async () => {
    files['d1/a.json'] = '{}';
    files['d2/b.json'] = '{}';
    await store.toggleDir('d2');
    let answer = () => {};
    onList = (dir) => (dir === '' ? new Promise<void>((resolve) => (answer = resolve)) : undefined);
    const refreshed = store.refreshTree();
    await store.toggleDir('d1');
    await store.toggleDir('d2');
    answer();
    await refreshed;
    expect([...useProjects.getState().expanded]).toEqual(['d1']);
    expect(useProjects.getState().entries.d1?.map((e) => e.path)).toEqual(['d1/a.json']);
  });

  it('saves over the file of the document itself without asking', async () => {
    await store.openEntry('models/chair.tessel');
    await execute('scene.add_primitive', { type: 'cube' });
    expect(await store.saveIntoProject('models', 'chair')).toBe(true);
    expect(useProjects.getState().replace).toBeNull();
    expect(JSON.parse(files['models/chair.tessel']!).objects).toHaveLength(1);
  });

  it('asks before it saves over the own file that changed on disk, and remembers the time it wrote', async () => {
    const { answerDiskChange, registerDiskDialog, usePendingDiskChange } = await import('../../bridge/saveGuard');
    const unregister = registerDiskDialog();
    const { changedOnDisk } = await import('../../bridge/fileTimes');
    const path = `${ROOT}\\models\\chair.tessel`;
    times[path] = 100;
    const id = await openChair(true);
    const original = files['models/chair.tessel'];
    times[path] = 200;

    let saving = store.saveIntoProject('models', 'chair');
    await vi.waitFor(() => expect(usePendingDiskChange.getState().name).not.toBeNull());
    answerDiskChange('cancel');
    expect(await saving).toBe(false);
    expect(files['models/chair.tessel']).toBe(original);

    saving = store.saveIntoProject('models', 'chair');
    await vi.waitFor(() => expect(usePendingDiskChange.getState().name).not.toBeNull());
    answerDiskChange('overwrite');
    expect(await saving).toBe(true);
    expect(JSON.parse(files['models/chair.tessel']!).objects).toHaveLength(1);
    // The file now has the time the save left on it.
    times[path] = 250;
    expect(await changedOnDisk(id, path)).toBe(true);
    times[path] = 200;
    expect(await changedOnDisk(id, path)).toBe(false);
    unregister();
  });

  it('remembers the time of a file an AI client wrote for the document, and refuses to save over a changed one', async () => {
    const { agentBeforeSave, agentRememberTime } = await import('../../bridge/saveGuard');
    const path = `${ROOT}\\models\\chair.tessel`;
    times[path] = 100;
    const id = await openChair(false);
    times[path] = 150;
    await expect(agentBeforeSave({ id, path })).rejects.toThrow(/changed on disk/);
    await agentRememberTime({ id, path });
    await expect(agentBeforeSave({ id, path })).resolves.toEqual({});
  });

  it('does not take other write errors for an existing file', async () => {
    writeError = 'Could not write: access denied';
    expect(await store.saveIntoProject('models', 'Lamp')).toBe(false);
    expect(useProjects.getState().replace).toBeNull();
  });

  it('opens a document once and switches to it the second time', async () => {
    await store.openEntry('models/chair.tessel');
    const opened = doc();
    expect(opened.filePath).toBe(`${ROOT}\\models\\chair.tessel`);
    const count = Object.keys(useApp.getState().docs).length;
    await execute('document.new', {});
    await store.openEntry('models/chair.tessel');
    expect(useApp.getState().activeDocId).toBe(opened.id);
    expect(Object.keys(useApp.getState().docs).length).toBe(count + 1);
  });

  it('hands files of other kinds to registered openers', async () => {
    files['assets/survival/models/block/stairs.json'] = '{"parent":"block/block"}';
    const seen: string[] = [];
    const unregister = store.registerProjectFileOpener('.json', async (file) => {
      seen.push(`${file.path} ${await file.readText()}`);
      return true;
    });
    await store.openEntry('assets/survival/models/block/stairs.json');
    unregister();
    expect(seen).toEqual(['assets/survival/models/block/stairs.json {"parent":"block/block"}']);
  });

  it('says why an item definition cannot be opened', async () => {
    files['assets/survival/items/gear.json'] = '{"model":{"type":"minecraft:model","model":"survival:item/gear"}}';
    // Registered here, not for the whole file: the model opener takes .json files before the test openers above.
    registerModelFileOpeners();
    const add = vi.spyOn(toastManager, 'add');
    const before = Object.keys(useApp.getState().docs);
    await store.openEntry('assets/survival/items/gear.json');
    expect(Object.keys(useApp.getState().docs)).toEqual(before);
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', description: expect.stringContaining('is a Minecraft item definition, which Tessel does not support.') }));
    add.mockRestore();
  });

  it('moves open documents along with a renamed folder', async () => {
    await store.openEntry('models/chair.tessel');
    await store.renameEntry('models', 'furniture', true);
    expect(files['furniture/chair.tessel']).toBeDefined();
    expect(doc().filePath).toBe(`${ROOT}\\furniture\\chair.tessel`);
  });

  it('keeps unsaved changes unsaved when a file or its folder is renamed', async () => {
    await store.openEntry('models/chair.tessel');
    await execute('scene.add_primitive', { type: 'cube' });
    await store.renameEntry('models', 'furniture', true);
    expect(doc()).toMatchObject({ filePath: `${ROOT}\\furniture\\chair.tessel`, dirty: true });
    await store.renameEntry('furniture/chair.tessel', 'stool', false);
    expect(doc()).toMatchObject({ filePath: `${ROOT}\\furniture\\stool.tessel`, name: 'stool', dirty: true });
    expect(calls.map((c) => c.command)).not.toContain('project_write_text');
  });

  it('keeps a saved document saved when its file is renamed', async () => {
    await store.openEntry('models/chair.tessel');
    await store.renameEntry('models/chair.tessel', 'stool', false);
    expect(doc()).toMatchObject({ filePath: `${ROOT}\\models\\stool.tessel`, name: 'stool', dirty: false });
  });

  it('keeps the extension when a file is renamed without one', async () => {
    await store.renameEntry('models/chair.tessel', 'stool', false);
    expect(calls.find((c) => c.command === 'project_move')!.args).toMatchObject({ from: 'models/chair.tessel', to: 'models/stool.tessel' });
  });

  it('commits exactly the files of the list, also when it holds every known change', async () => {
    changed = [{ path: 'models/chair.tessel', status: 'modified', staged: false }];
    await store.refreshTree();
    const shown = filesForCommit(useProjects.getState().status!.files);
    // Another program writes a file after the list was shown.
    changed = [...changed, { path: 'secret.json', status: 'new', staged: false }];
    await store.commit('Everything', shown, false);
    const commits = calls.filter((c) => c.command === 'git_commit').map((c) => c.args);
    expect(commits).toEqual([{ projectId: 'p1', message: 'Everything', files: ['models/chair.tessel'] }]);
  });

  it('never sends or receives a token', () => {
    const json = JSON.stringify(calls);
    expect(json).not.toMatch(/token/i);
  });
});
