// document.convert_models checks what it is about to write: a project file that would not open again is not written.
import { describe, expect, it, vi } from 'vitest';
import { testApp } from '../minecraft/testing';
import type { ModelFileService } from '../modelFiles';

vi.mock('../project', async (original) => {
  const real = await original<typeof import('../project')>();
  return {
    ...real,
    // Stands for a converted document the loader would refuse.
    parseProject: (text: string) => {
      if (text.includes('poisoned')) throw new Error('Not a valid Tessel file: test');
      return real.parseProject(text);
    },
  };
});

describe('convert_models', () => {
  it('reports a converted file that does not open again under failed, and writes it nowhere', async () => {
    const files: Record<string, string> = { '/p/poisoned.json': JSON.stringify({ elements: [] }), '/p/fine.json': JSON.stringify({ elements: [] }) };
    const written: string[] = [];
    const service: ModelFileService = {
      source: () => ({ model: async () => null, texture: async () => null }),
      list: async () => Object.keys(files),
      readJava: async (path) => ({ json: files[path], images: {} }),
      readBbmodel: async (path) => ({ text: files[path], images: {} }),
      write: async (path) => {
        written.push(path);
      },
    };
    const t = testApp({ modelFiles: service });
    const result = await t.run('document.convert_models', { folder: '/p', output: '/out' });
    expect(result.failed).toEqual([{ source: '/p/poisoned.json', error: 'Not a valid Tessel file: test' }]);
    expect(result.converted.map((c: { source: string }) => c.source)).toEqual(['/p/fine.json']);
    expect(written).toEqual(['/out/fine.tessel']);
  });
});
