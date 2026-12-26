import type { LibraryThumbSize } from '../../core/workDefaults';

/** The narrowest a thumbnail of the texture library gets (rem) at each size of the setting; "medium" is what the panel always had. */
export const thumbWidth: Record<LibraryThumbSize, number> = { small: 2.6, medium: 3.6, large: 5.4 };

/** The grid of the thumbnails: as many columns as fit. */
export const thumbColumns = (size: LibraryThumbSize): string => `repeat(auto-fill,minmax(${thumbWidth[size]}rem,1fr))`;
