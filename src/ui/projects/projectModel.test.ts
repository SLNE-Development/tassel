import { describe, expect, it } from 'vitest';
import type { ProjectEntry } from '../../bridge/projects';
import { absolutePath, fileKind, filesForCommit, folderForRepo, joinPath, movedPath, nameProblem, parentOf, relativeTo, samePath, stemOf, treeRows, withExtension, withGitStatus } from './projectModel';

const entry = (path: string, kind: 'dir' | 'file' = 'file'): ProjectEntry => ({ name: path.split('/').pop()!, path, kind, size: 0, modified: 0 });

describe('project paths', () => {
  it('joins and splits relative paths', () => {
    expect(joinPath('', 'chair.lowpo')).toBe('chair.lowpo');
    expect(joinPath('models/props', 'chair.lowpo')).toBe('models/props/chair.lowpo');
    expect(parentOf('models/props/chair.lowpo')).toBe('models/props');
    expect(parentOf('chair.lowpo')).toBe('');
    expect(stemOf('models/chair.lowpo')).toBe('chair');
    expect(stemOf('.hidden')).toBe('.hidden');
    expect(withExtension('chair', 'lowpo')).toBe('chair.lowpo');
    expect(withExtension('chair.LOWPO', 'lowpo')).toBe('chair.LOWPO');
  });

  it('builds absolute paths with the separator of the project folder', () => {
    expect(absolutePath('C:\\Teams\\survival', 'models/chair.lowpo')).toBe('C:\\Teams\\survival\\models\\chair.lowpo');
    expect(absolutePath('/home/me/survival/', 'models/chair.lowpo')).toBe('/home/me/survival/models/chair.lowpo');
    expect(absolutePath('/home/me/survival', '')).toBe('/home/me/survival');
  });

  it('recognises files inside the project folder only', () => {
    expect(relativeTo('C:\\Teams\\survival', 'c:\\teams\\Survival\\models\\chair.lowpo')).toBe('models/chair.lowpo');
    expect(relativeTo('C:\\Teams\\survival', 'C:\\Teams\\survival-old\\chair.lowpo')).toBeNull();
    expect(relativeTo('/home/me/survival', '/home/me/survival/a.lowpo')).toBe('a.lowpo');
    expect(relativeTo('/home/me/survival', '/home/me/Survival/a.lowpo')).toBeNull();
  });

  it('recognises a file under another spelling of its path', () => {
    const root = 'C:\\Teams\\survival';
    for (const path of [
      'C:\\Teams\\survival\\models\\..\\models\\chair.lowpo',
      'C:\\Teams\\survival\\\\models\\.\\chair.lowpo',
      '\\\\?\\C:\\Teams\\survival\\models\\chair.lowpo',
      '\\\\.\\C:\\Teams\\survival\\models\\chair.lowpo',
      'C:/Teams/other/../survival/models/chair.lowpo',
    ]) {
      expect(relativeTo(root, path), path).toBe('models/chair.lowpo');
      expect(samePath(path, `${root}\\models\\chair.lowpo`), path).toBe(true);
    }
    expect(relativeTo(root, `${root}\\..\\chair.lowpo`)).toBeNull();
    expect(relativeTo('\\\\host\\share\\p', '\\\\?\\UNC\\HOST\\share\\p\\a.lowpo')).toBe('a.lowpo');
    expect(relativeTo('C:\\', 'c:\\a.lowpo')).toBe('a.lowpo');
  });

  it('follows renamed folders', () => {
    expect(movedPath('models/props/chair.lowpo', 'models/props', 'models/furniture')).toBe('models/furniture/chair.lowpo');
    expect(movedPath('models/props', 'models/props', 'models/furniture')).toBe('models/furniture');
    expect(movedPath('models/props2/x.lowpo', 'models/props', 'models/furniture')).toBe('models/props2/x.lowpo');
  });

  it('checks names before asking the desktop side', () => {
    expect(nameProblem('  ')).toBe('empty');
    expect(nameProblem('a/b')).toBe('invalid');
    expect(nameProblem('what?')).toBe('invalid');
    expect(nameProblem('..')).toBe('invalid');
    expect(nameProblem('Oak Planks')).toBeNull();
  });

  it('names a clone after its repository and sorts files into kinds', () => {
    expect(folderForRepo('team/survival-models')).toBe('survival-models');
    expect(fileKind('chair.lowpo')).toBe('lowpo');
    expect(fileKind('stairs.json')).toBe('model');
    expect(fileKind('oak.PNG')).toBe('image');
    expect(fileKind('scan.glb')).toBe('mesh');
    expect(fileKind('pack.mcmeta')).toBe('data');
  });
});

describe('the same file', () => {
  it('ignores letter case and separators on Windows only', () => {
    expect(samePath('C:\\Teams\\a.lowpo', 'c:/teams/A.lowpo')).toBe(true);
    expect(samePath('\\\\server\\share\\a.lowpo', '\\\\Server\\share\\A.lowpo')).toBe(true);
    expect(samePath('C:\\Teams\\a.lowpo', 'C:\\Teams\\b.lowpo')).toBe(false);
    expect(samePath('/home/me/a.lowpo', '/home/me/a.lowpo')).toBe(true);
    expect(samePath('/home/me/a.lowpo', '/home/me/A.lowpo')).toBe(false);
  });
});

describe('tree rows', () => {
  it('shows the contents of expanded folders only, indented', () => {
    const entries = {
      '': [entry('assets', 'dir'), entry('models', 'dir'), entry('readme.json')],
      assets: [entry('assets/survival', 'dir')],
      'assets/survival': [entry('assets/survival/oak.png')],
      models: [entry('models/chair.lowpo')],
    };
    const rows = treeRows(entries, new Set(['assets', 'assets/survival']));
    expect(rows.map((r) => [r.entry.path, r.depth, r.expanded])).toEqual([
      ['assets', 0, true],
      ['assets/survival', 1, true],
      ['assets/survival/oak.png', 2, false],
      ['models', 0, false],
      ['readme.json', 0, false],
    ]);
  });
});

describe('git status in the tree', () => {
  const entries = { '': [entry('assets', 'dir'), entry('mixed', 'dir'), entry('clean', 'dir'), entry('chair.lowpo')], 'assets': [entry('assets/textures', 'dir')] };
  const file = (path: string, status: 'new' | 'modified' | 'deleted') => ({ path, status, staged: false });
  const marks = (result: Record<string, ProjectEntry[]>) => Object.fromEntries(Object.values(result).flat().map((e) => [e.path, e.git]));

  it('marks changed files, and folders with the common status of their changes or as modified', () => {
    const files = [file('assets/textures/oak.png', 'new'), file('assets/textures/birch.png', 'new'), file('mixed/a.json', 'new'), file('mixed/b.json', 'deleted'), file('chair.lowpo', 'modified')];
    expect(marks(withGitStatus(entries, files))).toEqual({ assets: 'new', 'assets/textures': 'new', mixed: 'modified', clean: undefined, 'chair.lowpo': 'modified' });
  });

  it('removes marks of changes that are gone', () => {
    const marked = withGitStatus(entries, [file('chair.lowpo', 'new')]);
    expect(marks(withGitStatus(marked, []))['chair.lowpo']).toBeUndefined();
  });
});

describe('files for a commit', () => {
  const files = [
    { path: 'chair.lowpo', status: 'modified' as const, staged: false },
    { path: 'table.lowpo', status: 'conflicted' as const, staged: false },
    { path: 'lamp.lowpo', status: 'new' as const, staged: false },
  ];

  it('takes every listed file except those in conflict', () => {
    expect(filesForCommit(files)).toEqual(['chair.lowpo', 'lamp.lowpo']);
  });

  it('takes a repository inside the project only when it is ticked', () => {
    const nested = [...files, { path: 'nested/', status: 'new' as const, staged: false }];
    expect(filesForCommit(nested)).toEqual(['chair.lowpo', 'lamp.lowpo']);
    expect(filesForCommit(nested, new Set(['nested/']))).toEqual(['nested/']);
  });

  it('takes only ticked files that are still listed and not in conflict', () => {
    expect(filesForCommit(files, new Set(['lamp.lowpo', 'table.lowpo', 'gone.lowpo']))).toEqual(['lamp.lowpo']);
  });
});
