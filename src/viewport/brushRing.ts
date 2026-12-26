/** The circle of the paint brush under the pointer (texture and weight painting): hidden until placed, never takes the pointer. Added to `container`. */
export function createBrushRing(container: HTMLElement): HTMLDivElement {
  const ring = document.createElement('div');
  Object.assign(ring.style, {
    display: 'none',
    position: 'absolute',
    left: '0',
    top: '0',
    pointerEvents: 'none',
    boxSizing: 'border-box',
    borderRadius: '50%',
    border: '1px solid rgb(255 255 255 / 0.9)',
    boxShadow: '0 0 0 1px rgb(0 0 0 / 0.55), inset 0 0 0 1px rgb(0 0 0 / 0.55)',
  });
  container.appendChild(ring);
  return ring;
}
