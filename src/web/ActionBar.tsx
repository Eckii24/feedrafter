import type { ReactNode } from 'react';

/**
 * Actions for a long list, pinned to the bottom edge of the viewport so they are visible without
 * scrolling. Renders an in-flow spacer of the bar's height, so the last list entries stay reachable.
 */
export function ActionBar({ label, children }: { label: string; children: ReactNode }) {
  return <>
    <div aria-hidden="true" className="h-20" />
    <div role="region" aria-label={label}
      className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-surface/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_12px_rgba(15,23,42,0.08)] backdrop-blur">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-end gap-2 px-3 py-2 sm:px-6">{children}</div>
    </div>
  </>;
}
