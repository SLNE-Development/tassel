import { describe, expect, it } from 'vitest';
import { parseObj } from './obj';

const QUAD = ['v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0'];
const faces = (lines: string[], newline = '\n') => parseObj(lines.join(newline), 'x').objects.map((o) => o.mesh.faces);

describe('OBJ lines continued with a backslash', () => {
  it('joins them, also before \\r\\n', () => {
    for (const newline of ['\n', '\r\n']) {
      expect(faces([...QUAD, 'f 1 2 \\', '3 4'], newline)).toEqual([[[0, 1, 2, 3]]]);
      // Several in a row, without a space before the backslash, and in a vertex statement.
      expect(faces(['v 0 \\', '0 0', ...QUAD.slice(1), 'f 1\\', '2\\', '3 4'], newline)).toEqual([[[0, 1, 2, 3]]]);
    }
  });

  it('names the line where the statement starts in errors, and counts the joined lines', () => {
    expect(() => faces([...QUAD, 'f 1 2 \\', '3 9'])).toThrow('the face in line 5 ');
    expect(() => faces([...QUAD, 'f 1 2 \\', '3 4', 'f 1 2 9'])).toThrow('the face in line 7 ');
  });

  it('accepts a backslash on the last line', () => {
    expect(faces([...QUAD, 'f 1 2 3 4 \\'])).toEqual([[[0, 1, 2, 3]]]);
    expect(faces([...QUAD, 'f 1 2 3 4 \\', ''])).toEqual([[[0, 1, 2, 3]]]);
  });

  it('does not continue comments and names, which may end in a backslash', () => {
    const scene = parseObj(['# from C:\\models\\', 'o part\\', ...QUAD, 'usemtl m\\', 'f 1 2 3'].join('\n'), 'x');
    expect(scene.objects.map((o) => [o.name, o.mesh.faces])).toEqual([['part\\', [[0, 1, 2]]]]);
    expect(scene.materials.map((m) => m.name)).toEqual(['m\\']);
  });
});
