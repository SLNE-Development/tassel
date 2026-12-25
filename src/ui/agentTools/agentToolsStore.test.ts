import { describe, expect, it } from 'vitest';
import type { Finding } from '../../core/agent/checks';
import { findingsFor, setCheckResult, useAgentToolsUi, validZoom } from './agentToolsStore';

const finding = { rule: 'coplanar', objectId: 'o1', name: 'A' } as Finding;

describe('check results per document', () => {
  it('shows findings only for the document they were found in', () => {
    setCheckResult('doc1', [finding], 1);
    const ui = useAgentToolsUi.getState();
    expect(findingsFor(ui, 'doc1')).toEqual({ findings: [finding], total: 1 });
    expect(findingsFor(ui, 'doc2')).toEqual({ findings: null, total: 0 });
  });
});

describe('gallery zoom', () => {
  it('ignores a zoom index that no longer exists', () => {
    expect(validZoom(2, 3)).toBe(2);
    expect(validZoom(2, 1)).toBeNull();
    expect(validZoom(null, 3)).toBeNull();
    expect(validZoom(0, 0)).toBeNull();
  });
});
