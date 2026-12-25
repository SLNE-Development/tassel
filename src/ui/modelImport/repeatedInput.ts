// A dialog that asks one question after the other keeps its buttons between two questions, so the rest of
// a double click or of a held key would answer the next one unseen.

/** The second or a later click of a double (triple, ...) click, as the system counts it. */
export function isRepeatedClick(event: { detail?: number }): boolean {
  return (event.detail ?? 0) > 1;
}

/** The auto repeat of a held Enter (clicks the focused button) or Escape (closes the dialog). */
export function isRepeatedKey(event: { key: string; repeat: boolean }): boolean {
  return event.repeat && (event.key === 'Enter' || event.key === 'Escape');
}
