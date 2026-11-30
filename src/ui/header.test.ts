import { describe, expect, it } from 'vitest';
import { applyNativeJobEvent } from '../bridge/nativeJobs';
import { getJob, useJobs } from '../app/jobs';
import { startsWindowDrag } from './WindowControls';

/** A minimal element tree: `closest` matches by role / tag like the real selector list. */
function element(tag: string, role: string | null, parent: FakeElement | null): FakeElement {
  return { tag, role, parent };
}
interface FakeElement {
  tag: string;
  role: string | null;
  parent: FakeElement | null;
}
function asElement(node: FakeElement): Element {
  const self = {
    contains: (other: Element) => {
      for (let n: FakeElement | null = (other as unknown as { __node: FakeElement }).__node; n; n = n.parent) if (n === node) return true;
      return false;
    },
    closest: (selector: string) => {
      for (let n: FakeElement | null = node; n; n = n.parent) {
        const roleHit = n.role !== null && selector.includes(`[role="${n.role}"]`);
        const tagHit = selector.split(',').some((part) => part.trim() === n.tag);
        if (roleHit || tagHit) return n;
      }
      return null;
    },
    __node: node,
  };
  return self as unknown as Element;
}

describe('window dragging from the top bar', () => {
  const bar = element('header', null, null);
  const empty = element('div', null, bar);
  const button = element('button', null, bar);
  // A menu popup is portaled out of the bar, but React still bubbles its events through the bar.
  const body = element('body', null, null);
  const popup = element('div', 'menu', body);
  const checkbox = element('div', 'menuitemcheckbox', popup);
  const padding = element('div', null, popup);

  it('drags on empty space of the bar only', () => {
    expect(startsWindowDrag(asElement(bar), asElement(empty))).toBe(true);
    expect(startsWindowDrag(asElement(bar), asElement(button))).toBe(false);
  });

  it('never drags for clicks in menus that are not inside the bar (the dead "Zeitleiste anzeigen" entry)', () => {
    expect(startsWindowDrag(asElement(bar), asElement(checkbox))).toBe(false);
    expect(startsWindowDrag(asElement(bar), asElement(padding))).toBe(false);
    expect(startsWindowDrag(asElement(bar), null)).toBe(false);
  });
});

describe('native jobs (batches) in the activity list', () => {
  it('follows a batch from start to end', () => {
    useJobs.setState({ jobs: [] });
    applyNativeJobEvent({ jobId: 'b1', phase: 'start', kind: 'batch', title: 'batch', detail: 'C:\\w\\stadt.json', total: 816, documentId: 'd', origin: 'agent' });
    applyNativeJobEvent({ jobId: 'b1', phase: 'progress', done: 526, total: 816, current: '#526 scene_add_mesh' });
    expect(getJob('b1')).toMatchObject({ status: 'running', done: 526, total: 816, current: '#526 scene_add_mesh', origin: 'agent', canCancel: true });
    applyNativeJobEvent({ jobId: 'b1', phase: 'end', status: 'cancelled', done: 526, error: 'Das Dokument wurde geschlossen' });
    expect(getJob('b1')).toMatchObject({ status: 'cancelled', error: 'Das Dokument wurde geschlossen' });
  });

  it('marks a batch with failed commands as failed and lists them', () => {
    useJobs.setState({ jobs: [] });
    applyNativeJobEvent({ jobId: 'b2', phase: 'start', total: 3 });
    applyNativeJobEvent({ jobId: 'b2', phase: 'end', status: 'failed', done: 2, errors: [{ index: 2, tool: 'scene_fail', message: 'boom' }] });
    expect(getJob('b2')).toMatchObject({ status: 'failed', errors: [{ index: 2, tool: 'scene_fail', message: 'boom' }] });
  });
});
