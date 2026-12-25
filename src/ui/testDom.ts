// A very small DOM for component tests: the test run has no browser, and react-dom needs only a little of one
// to mount, update and unmount. Events are not dispatched; a test calls the element's React handler (`fire`).
import { vi } from 'vitest';

class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes = new Map<string, string>();
  style = { setProperty: () => {}, removeProperty: () => {} };
  nodeValue: string | null = null;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    readonly ownerDocument: unknown,
  ) {}
  get tagName() {
    return this.nodeName;
  }
  get parentElement() {
    return this.parentNode;
  }
  get children() {
    return this.childNodes.filter((c) => c.nodeType === 1);
  }
  contains(node: unknown): boolean {
    return node === this || this.childNodes.some((c) => c.contains(node));
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get textContent(): string {
    return this.nodeType === 3 ? (this.nodeValue ?? '') : this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.childNodes = [];
    if (text !== '') this.appendChild(createText(this.ownerDocument, String(text)));
  }
  appendChild(child: FakeNode) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: FakeNode, before: FakeNode) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(this.childNodes.indexOf(before), 0, child);
    return child;
  }
  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: unknown) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  select() {}
  focus() {}
  addEventListener() {}
  removeEventListener() {}
}

function createText(document: unknown, text: string): FakeNode {
  const node = new FakeNode(3, '#text', document);
  node.nodeValue = text;
  return node;
}

/** Installs `window` and `document`. Call it before react-dom is imported (import that dynamically). */
export function installDom(extra: Record<string, unknown> = {}) {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener: () => {}, removeEventListener: () => {}, activeElement: null };
  const element = (tag: string) => new FakeNode(1, tag.toUpperCase(), document);
  document.createElement = element;
  document.createElementNS = (namespaceURI: string, tag: string) => Object.assign(new FakeNode(1, tag, document), { namespaceURI });
  document.createTextNode = (text: string) => createText(document, text);
  document.createComment = () => new FakeNode(8, '#comment', document);
  document.documentElement = element('html');
  document.body = element('body');
  // A real event target, so a test can send the window-wide pointer events the drag handling listens to.
  const events = new EventTarget();
  const window = {
    document,
    innerWidth: 1000,
    innerHeight: 800,
    HTMLIFrameElement: class {},
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    location: { reload: () => {} },
    ...extra,
  };
  document.defaultView = window;
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  /** A window-level pointer event ("pointerdown", "pointerup"). */
  const pointer = (type: string) => void window.dispatchEvent(new Event(type));
  return { window, pointer, container: () => element('div') };
}

export type TestElement = FakeNode;

/** Every element below (and including) `root` with that tag name. */
export function elements(root: unknown, tag: string): FakeNode[] {
  const node = root as FakeNode;
  return [...(node.nodeName === tag.toUpperCase() ? [node] : []), ...node.childNodes.flatMap((c) => elements(c, tag))];
}

/** The button with exactly that text. */
export function button(root: unknown, text: string): FakeNode {
  const found = elements(root, 'button').find((b) => b.textContent === text);
  if (!found) throw new Error(`No button "${text}" in: ${(root as FakeNode).textContent}`);
  return found;
}

/** Calls the React handler of an element ("onClick", "onPointerDown", ...). */
export function fire(node: FakeNode, handler: string, event: Record<string, unknown> = {}): void {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
  const props = (node as unknown as Record<string, Record<string, (e: unknown) => void>>)[key];
  props[handler]({ preventDefault: () => {}, stopPropagation: () => {}, currentTarget: node, ...event });
}
