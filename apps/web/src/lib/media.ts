import { useSyncExternalStore } from 'react';

/** Whether a CSS media query matches right now, updating when it changes. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = matchMedia(query);
      m.addEventListener('change', on);
      return () => m.removeEventListener('change', on);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}

/** Phone width: below Tailwind's `sm` breakpoint. */
export const usePhone = () => useMedia('(max-width: 639.98px)');
