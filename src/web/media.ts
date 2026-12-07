import { useSyncExternalStore } from 'react';

/** Tailwind's `sm` breakpoint: from here on the reader shows its wide layout. */
const wideQuery = '(min-width: 40rem)';

function subscribe(change: () => void) {
  const media = window.matchMedia(wideQuery);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
}

/**
 * True at `sm` and wider. For layouts that differ in content, not only in styling: rendering one variant
 * keeps hidden duplicates (buttons, images) out of the page.
 */
export function useWide(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(wideQuery).matches);
}
