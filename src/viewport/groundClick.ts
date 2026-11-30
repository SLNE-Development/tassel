// A one-slot hook for tools that place things on the ground by clicking in the viewport (the world
// tools: road nodes, terrain brush, river / lake / building outlines). While a handler is set, a left
// click in object mode reports the clicked ground point instead of selecting.

/** `tolerance`: how many meters a few pixels are at that point (for snapping to existing points). */
export type GroundClickHandler = (x: number, z: number, y: number, tolerance: number) => void;

let handler: GroundClickHandler | null = null;

export function setGroundClickHandler(next: GroundClickHandler | null): void {
  handler = next;
}

export function groundClickHandler(): GroundClickHandler | null {
  return handler;
}
