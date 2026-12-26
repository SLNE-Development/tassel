import type { HintPart } from '../i18n/de';

/** A hint from the dictionary: its text as it is, and the labels of shortcuts drawn as keys with `keyClass`. */
export function HintParts({ parts, keyClass }: { parts: readonly HintPart[]; keyClass: string }) {
  return (
    <>
      {parts.map((part, index) =>
        typeof part === 'string' ? (
          part
        ) : (
          <kbd key={index} className={keyClass}>
            {part.key}
          </kbd>
        ),
      )}
    </>
  );
}
