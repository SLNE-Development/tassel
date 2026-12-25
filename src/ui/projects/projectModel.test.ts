import { describe, expect, it } from 'vitest';
import type { ProjectEntry } from '../../bridge/projects';
import { absolutePath, fileKind, filesForCommit, folderForRepo, joinPath, movedPath, nameProblem, parentOf, relativeTo, samePath, stemOf, treeRows, withExtension, withGitStatus } from './projectModel';

const entry = (path: string, kind: 'dir' | 'file' = 'file'): ProjectEntry => ({ name: path.split('/').pop()!, path, kind, size: 0, modified: 0 });

describe('project paths', () => {
  it('joins and splits relative paths', () => {
    expect(joinPath('', 'chair.tessel')).toBe('chair.tessel');
    expect(joinPath('models/props', 'chair.tessel')).toBe('models/props/chair.tessel');
    expect(parentOf('models/props/chair.tessel')).toBe('models/props');
    expect(parentOf('chair.tessel')).toBe('');
    expect(stemOf('models/chair.tessel')).toBe('chair');
    expect(stemOf('.hidden')).toBe('.hidden');
    expect(withExtension('chair', 'tessel')).toBe('chair.tessel');
    expect(withExtension('chair.TESSEL', 'tessel')).toBe('chair.TESSEL');
  });

  it('builds absolute paths with the separator of the project folder', () => {
    expect(absolutePath('C:\\Teams\\survival', 'models/chair.tessel')).toBe('C:\\Teams\\survival\\models\\chair.tessel');
    expect(absolutePath('/home/me/survival/', 'models/chair.tessel')).toBe('/home/me/survival/models/chair.tessel');
    expect(absolutePath('/home/me/survival', '')).toBe('/home/me/survival');
  });

  it('recognises files inside the project folder only', () => {
    expect(relativeTo('C:\\Teams\\survival', 'c:\\teams\\Survival\\models\\chair.tessel')).toBe('models/chair.tessel');
    expect(relativeTo('C:\\Teams\\survival', 'C:\\Teams\\survival-old\\chair.tessel')).toBeNull();
    expect(relativeTo('/home/me/survival', '/home/me/survival/a.tessel')).toBe('a.tessel');
    expect(relativeTo('/home/me/survival', '/home/me/Survival/a.tessel')).toBeNull();
  });

  it('recognises a file under another spelling of its path', () => {
    const root = 'C:\\Teams\\survival';
    for (const path of [
      'C:\\Teams\\survival\\models\\..\\models\\chair.tessel',
      'C:\\Teams\\survival\\\\models\\.\\chair.tessel',
      '\\\\?\\C:\\Teams\\survival\\models\\chair.tessel',
      '\\\\.\\C:\\Teams\\survival\\models\\chair.tessel',
      'C:/Teams/other/../survival/models/chair.tessel',
    ]) {
      expect(relativeTo(root, path), path).toBe('models/chair.tessel');
      expect(samePath(path, `${root}\\models\\chair.tessel`), path).toBe(true);
    }
    expect(relativeTo(root, `${root}\\..\\chair.tessel`)).toBeNull();
    expect(relativeTo('\\\\host\\share\\p', '\\\\?\\UNC\\HOST\\share\\p\\a.tessel')).toBe('a.tessel');
    expect(relativeTo('C:\\', 'c:\\a.tessel')).toBe('a.tessel');
  });

  it('follows renamed folders', () => {
    expect(movedPath('models/props/chair.tessel', 'models/props', 'models/furniture')).toBe('models/furniture/chair.tessel');
    expect(movedPath('models/props', 'models/props', 'models/furniture')).toBe('models/furniture');
    expect(movedPath('models/props2/x.tessel', 'models/props', 'models/furniture')).toBe('models/props2/x.tessel');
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
    expect(fileKind('chair.tessel')).toBe('tessel');
    expect(fileKind('stairs.json')).toBe('model');
    expect(fileKind('oak.PNG')).toBe('image');
    expect(fileKind('scan.glb')).toBe('mesh');
    expect(fileKind('pack.mcmeta')).toBe('data');
  });
});

describe('the same file', () => {
  it('ignores letter case and separators on Windows only', () => {
    expect(samePath('C:\\Teams\\a.tessel', 'c:/teams/A.tessel')).toBe(true);
    expect(samePath('\\\\server\\share\\a.tessel', '\\\\Server\\share\\A.tessel')).toBe(true);
    expect(samePath('C:\\Teams\\a.tessel', 'C:\\Teams\\b.tessel')).toBe(false);
    expect(samePath('/home/me/a.tessel', '/home/me/a.tessel')).toBe(true);
    expect(samePath('/home/me/a.tessel', '/home/me/A.tessel')).toBe(false);
  });
});

describe('tree rows', () => {
  it('shows the contents of expanded folders only, indented', () => {
    const entries = {
      '': [entry('assets', 'dir'), entry('models', 'dir'), entry('readme.json')],
      assets: [entry('assets/survival', 'dir')],
      'assets/survival': [entry('assets/survival/oak.png')],
      models: [entry('models/chair.tessel')],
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
  const entries = { '': [entry('assets', 'dir'), entry('mixed', 'dir'), entry('clean', 'dir'), entry('chair.tessel')], 'assets': [entry('assets/textures', 'dir')] };
  const file = (path: string, status: 'new' | 'modified' | 'deleted') => ({ path, status, staged: false });
  const marks = (result: Record<string, ProjectEntry[]>) => Object.fromEntries(Object.values(result).flat().map((e) => [e.path, e.git]));

  it('marks changed files, and folders with the common status of their changes or as modified', () => {
    const files = [file('assets/textures/oak.png', 'new'), file('assets/textures/birch.png', 'new'), file('mixed/a.json', 'new'), file('mixed/b.json', 'deleted'), file('chair.tessel', 'modified')];
    expect(marks(withGitStatus(entries, files))).toEqual({ assets: 'new', 'assets/textures': 'new', mixed: 'modified', clean: undefined, 'chair.tessel': 'modified' });
  });

  it('removes marks of changes that are gone', () => {
    const marked = withGitStatus(entries, [file('chair.tessel', 'new')]);
    expect(marks(withGitStatus(marked, []))['chair.tessel']).toBeUndefined();
  });
});

describe('files for a commit', () => {
  const files = [
    { path: 'chair.tessel', status: 'modified' as const, staged: false },
    { path: 'table.tessel', status: 'conflicted' as const, staged: false },
    { path: 'lamp.tessel', status: 'new' as const, staged: false },
  ];

  it('takes every listed file except those in conflict', () => {
    expect(filesForCommit(files)).toEqual(['chair.tessel', 'lamp.tessel']);
  });

  it('takes a repository inside the project only when it is ticked', () => {
    const nested = [...files, { path: 'nested/', status: 'new' as const, staged: false }];
    expect(filesForCommit(nested)).toEqual(['chair.tessel', 'lamp.tessel']);
    expect(filesForCommit(nested, new Set(['nested/']))).toEqual(['nested/']);
  });

  it('takes only ticked files that are still listed and not in conflict', () => {
    expect(filesForCommit(files, new Set(['lamp.tessel', 'table.tessel', 'gone.tessel']))).toEqual(['lamp.tessel']);
  });
});
