import type { ReactElement, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

// The panels are called as plain functions below, so their hooks must not need a renderer.
vi.mock('../../i18n', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../i18n')>();
  return { ...original, useT: () => original.getT() };
});
vi.mock('./sceneUi', async (importOriginal) => {
  const original = await importOriginal<typeof import('./sceneUi')>();
  const useSceneUi = Object.assign((select: (s: ReturnType<typeof original.useSceneUi.getState>) => unknown) => select(original.useSceneUi.getState()), original.useSceneUi);
  return { ...original, useSceneUi };
});

const { AreaPanel, BrushPanel, panelEventGuards } = await import('./SceneToolOverlay');
const { NumberField } = await import('./NumberField');
const { useSceneUi } = await import('./sceneUi');

/** All elements below `node`, depth first. */
function elements(node: ReactNode): ReactElement<{ children?: ReactNode }>[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  const element = node as ReactElement<{ children?: ReactNode }>;
  return [element, ...elements(element.props?.children)];
}

describe('tool toolbars inside the drawing layer (#314)', () => {
  it('keep pointer and mouse events away from the layer', () => {
    for (const handler of Object.values(panelEventGuards)) {
      const event = { stopPropagation: vi.fn() };
      handler(event);
      expect(event.stopPropagation).toHaveBeenCalledOnce();
    }
    expect(Object.keys(panelEventGuards)).toEqual(expect.arrayContaining(['onPointerDown', 'onPointerUp', 'onPointerMove']));
  });

  it('are wired to the guards on the area and brush panel roots', () => {
    const roots = [AreaPanel({ points: 0, onFinish: () => {}, onCancel: () => {} }), BrushPanel()] as ReactElement<Record<string, unknown>>[];
    for (const root of roots) {
      for (const [name, handler] of Object.entries(panelEventGuards)) expect(root.props[name]).toBe(handler);
    }
  });
});

describe('brush panel number fields (#316)', () => {
  it('commit parsed numbers through NumberField and fall back to 1', () => {
    useSceneUi.setState({ tool: 'brush' });
    const fields = elements(BrushPanel()).filter((e) => e.type === NumberField) as unknown as ReactElement<{ onCommit(v: number | null): void }>[];
    expect(fields).toHaveLength(2);
    fields[0].props.onCommit(4);
    fields[1].props.onCommit(null);
    expect(useSceneUi.getState().brushRadius).toBe(4);
    expect(useSceneUi.getState().brushSpacing).toBe(1);
  });
});
