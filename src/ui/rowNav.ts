/** The part of a DOM element the row walk needs. */
export interface SiblingNode<T> {
  nextElementSibling: T | null;
  previousElementSibling: T | null;
}

/**
 * The closest sibling in `direction` that satisfies `isRow`. Elements between rows that are not rows
 * themselves (the instance list of an expanded set) are skipped instead of ending the walk.
 */
export function siblingRow<T extends SiblingNode<T>>(from: T, direction: 1 | -1, isRow: (el: T) => boolean): T | null {
  let el = direction === 1 ? from.nextElementSibling : from.previousElementSibling;
  while (el && !isRow(el)) el = direction === 1 ? el.nextElementSibling : el.previousElementSibling;
  return el;
}
