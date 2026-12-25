import { describe, expect, it } from 'vitest';
import { siblingRow, type SiblingNode } from './rowNav';

interface Node extends SiblingNode<Node> {
  name: string;
  row: boolean;
}

/** A list of siblings: names ending in "*" are non-row containers. */
function list(...names: string[]): Node[] {
  const nodes: Node[] = names.map((n) => ({ name: n, row: !n.endsWith('*'), nextElementSibling: null, previousElementSibling: null }));
  nodes.forEach((n, i) => {
    n.previousElementSibling = nodes[i - 1] ?? null;
    n.nextElementSibling = nodes[i + 1] ?? null;
  });
  return nodes;
}
const isRow = (n: Node) => n.row;

describe('siblingRow', () => {
  it('steps over a non-row container in both directions', () => {
    const [set, , plane] = list('set', 'instances*', 'plane');
    expect(siblingRow(set, 1, isRow)).toBe(plane);
    expect(siblingRow(plane, -1, isRow)).toBe(set);
  });

  it('returns the direct neighbour when it is a row and null at the ends', () => {
    const [a, b] = list('a', 'b');
    expect(siblingRow(a, 1, isRow)).toBe(b);
    expect(siblingRow(a, -1, isRow)).toBeNull();
    expect(siblingRow(b, 1, isRow)).toBeNull();
  });
});
