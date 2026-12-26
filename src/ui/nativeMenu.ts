// The desktop app has no use for the browser's context menu: its "Refresh" reloads the window. Text fields keep
// theirs, for cut, copy and paste. The app's own menus are not affected, as the event still reaches them.

const textFields = [
  'textarea',
  'input:not([type])',
  ...['text', 'search', 'url', 'tel', 'email', 'password', 'number'].map((type) => `input[type="${type}"]`),
  '[contenteditable]:not([contenteditable="false"])',
].join(', ');

/** Whether a right click on `target` may show the browser's own menu. */
export function keepsNativeMenu(target: EventTarget | null): boolean {
  return !!(target as Partial<Element> | null)?.closest?.(textFields);
}

export function suppressNativeMenu(event: Event): void {
  if (!keepsNativeMenu(event.target)) event.preventDefault();
}

/** On the window in the bubble phase: after the handlers of the app's own menus. */
export function installNativeMenuGuard(): void {
  window.addEventListener('contextmenu', suppressNativeMenu);
}
