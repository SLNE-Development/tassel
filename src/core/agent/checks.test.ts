import { describe, expect, it } from 'vitest';
import { checkRules, overlappingPairs, pointTriangleDistance2, rectTriangleDistance2, runChecks } from './checks';
import { projectToRect } from './sheet';
import { boxObject, quadObject, stateOf } from './testing';

const building = { meta: { kind: 'building' } };

/** A small town with one problem of every kind. */
function town() {
  return stateOf([
    quadObject('ground', -300, 300, -300, 300, -0.5, { meta: { kind: 'ground' } }),
    quadObject('river', 50, 70, -100, 100, 0, { meta: { kind: 'water' } }),
    quadObject('road', -5, 5, -100, 100, 0.05, { meta: { kind: 'road' } }),
    boxObject('ok', [4, 4, 4], [10, 0, 30], building),
    boxObject('wet', [4, 4, 4], [60, -1, 0], building),
    boxObject('onRoad', [4, 4, 4], [0, 0, 10], building),
    boxObject('far', [4, 4, 4], [200, 0, 0], building),
    boxObject('kite', [1, 1, 1], [-30, 5, 0]),
    boxObject('wallA', [2, 2, 2], [-30, 0, 30]),
    boxObject('wallB', [2, 2, 2], [-28, 0, 30]),
    boxObject('o1', [4, 4, 4], [-60, 0, 0], { groupId: 'g1' }),
    boxObject('o2', [4, 4, 4], [-58, 0, 0], { groupId: 'g2' }),
  ]);
}

describe('scene checks', () => {
  const state = town();
  const findings = runChecks(state, state.order, checkRules, { maxRoadDistance: 60 });
  const by = (rule: string) =>
    findings
      .filter((f) => f.rule === rule)
      .map((f) => [f.name, f.otherName].filter(Boolean).sort().join('+'))
      .sort();

  it('finds every kind of problem once', () => {
    expect(by('coplanar')).toEqual(['o1+o2', 'wallA+wallB']);
    expect(by('inside_water')).toEqual(['river+wet']);
    expect(by('floating')).toEqual(['kite']);
    expect(by('intersects_road')).toEqual(['onRoad+road']);
    expect(by('no_road_access')).toEqual(['far']);
    expect(by('overlaps')).toEqual(['o1+o2']);
  });

  it('gives each finding a position and a camera that sees it', () => {
    for (const finding of findings) {
      expect(finding.message.length).toBeGreaterThan(10);
      expect(projectToRect(finding.position, finding.camera, { x: 0, y: 0, width: 400, height: 300 }), `${finding.rule} ${finding.name}`).not.toBeNull();
    }
    const kite = findings.find((f) => f.rule === 'floating')!;
    expect(kite.position).toEqual([-30, 5, 0]);
  });

  it('only reports targets, with the rest of the scene as surroundings', () => {
    const only = runChecks(state, ['kite', 'ok'], checkRules, { maxRoadDistance: 60 });
    expect(only.map((f) => f.name)).toEqual(['kite']);
  });

  it('reports overlaps within one group only on request', () => {
    const same = stateOf([boxObject('a', [4, 4, 4], [0, 0, 0], { groupId: 'g' }), boxObject('b', [4, 4, 4], [1, 0, 0], { groupId: 'g' })]);
    expect(runChecks(same, same.order, ['overlaps'])).toHaveLength(0);
    expect(runChecks(same, same.order, ['overlaps'], { sameGroup: true })).toHaveLength(1);
  });

  it('says so when there are no roads at all', () => {
    const lonely = stateOf([boxObject('h', [4, 4, 4], [0, 0, 0], building)]);
    expect(runChecks(lonely, lonely.order, ['no_road_access'])[0].message).toMatch(/no objects with meta.kind "road"/);
  });
});

describe('check geometry', () => {
  it('sweeps for overlapping boxes', () => {
    const boxes = [
      { box: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } },
      { box: { min: [5, 0, 0] as [number, number, number], max: [6, 1, 1] as [number, number, number] } },
      { box: { min: [0.5, 0.5, 0.5] as [number, number, number], max: [2, 2, 2] as [number, number, number] } },
    ];
    expect(overlappingPairs(boxes)).toEqual([[0, 2]]);
    expect(overlappingPairs(boxes, 2)).toHaveLength(3);
  });

  it('measures distances on the ground', () => {
    const tri = [0, 0, 4, 0, 0, 4];
    expect(pointTriangleDistance2(1, 1, tri)).toBe(0);
    expect(pointTriangleDistance2(-3, 0, tri)).toBe(3);
    expect(rectTriangleDistance2([5, 0], [6, 1], tri)).toBeCloseTo(1, 6);
    expect(rectTriangleDistance2([-1, -1], [1, 1], tri)).toBe(0);
  });
});

/** A flat n x n grid of quads at height y, `size` wide, shifted by `shift` on X / Z. */
function gridObject(id: string, n: number, size: number, y: number, shift: number) {
  const positions: number[] = [];
  for (let i = 0; i <= n; i++) for (let k = 0; k <= n; k++) positions.push(shift + (i * size) / n, y, shift + (k * size) / n);
  const faces: number[][] = [];
  for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) faces.push([i * (n + 1) + k, i * (n + 1) + k + 1, (i + 1) * (n + 1) + k + 1, (i + 1) * (n + 1) + k]);
  return { ...quadObject(id, 0, 1, 0, 1, y), mesh: { positions, faces } };
}

describe('coplanar check on dense meshes', () => {
  const dense = stateOf([gridObject('a', 140, 70, 0, 0), gridObject('b', 140, 70, 0.005, 0.1)]);

  it('compares each face only with faces nearby and still finds the z-fighting', () => {
    // Counted work instead of wall-clock time, so a slow or busy machine cannot fail it. Each object has
    // 140 x 140 quads, so comparing every pair takes hundreds of millions of comparisons. A budget that grows
    // linearly with the mesh size (50 per quad of both objects) is only enough when each face meets a bounded
    // number of neighbours; quadratic behaviour runs out of it and reports the pair as truncated.
    const quads = 2 * 140 * 140;
    const found = runChecks(dense, dense.order, ['coplanar'], { coplanarMaxComparisons: 50 * quads });
    expect(found.some((f) => /truncated/.test(f.message))).toBe(false);
    expect(found.some((f) => f.rule === 'coplanar')).toBe(true);
  });

  it('reports when the comparison budget ran out', () => {
    const found = runChecks(dense, dense.order, ['coplanar'], { coplanarMaxComparisons: 1000 });
    expect(found.some((f) => /truncated/.test(f.message))).toBe(true);
  });

  it('does not report truncation for small meshes', () => {
    const s = town();
    expect(runChecks(s, s.order, ['coplanar']).some((f) => /truncated/.test(f.message))).toBe(false);
  });
});
