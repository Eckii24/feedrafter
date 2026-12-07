import { useEffect, useRef, useState } from 'react';

/** Pull distance (px, after resistance) at which releasing refreshes. */
export const pullThreshold = 70;
const maxPull = 110;

/** Visible pull distance for a finger that moved `delta` px down from where it touched; damped and capped. */
export function pullDistance(delta: number): number {
  return delta <= 0 ? 0 : Math.min(maxPull, delta * 0.5);
}

/**
 * Pull-to-refresh for the page itself: a touch that starts at the very top and drags down shows the
 * returned distance, and releasing past `pullThreshold` calls `onRefresh`. Touches that start inside
 * an element marked `data-no-pull` (header, menus, scrollable lists) are ignored.
 */
export function usePullToRefresh(onRefresh: () => void, enabled: boolean): number {
  const [pull, setPull] = useState(0);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  useEffect(() => {
    if (!enabled) return;
    let startY: number | null = null;
    let distance = 0;
    const reset = () => { startY = null; if (distance) { distance = 0; setPull(0); } };
    const start = (event: TouchEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      startY = event.touches.length === 1 && window.scrollY <= 0 && !target?.closest('[data-no-pull]') ? event.touches[0]!.clientY : null;
      distance = 0;
    };
    const move = (event: TouchEvent) => {
      if (startY === null) return;
      if (event.touches.length !== 1 || window.scrollY > 0) { reset(); return; }
      const next = pullDistance(event.touches[0]!.clientY - startY);
      if (next !== distance) { distance = next; setPull(next); }
    };
    const end = () => {
      const fire = startY !== null && distance >= pullThreshold;
      reset();
      if (fire) refresh.current();
    };
    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', end);
    window.addEventListener('touchcancel', reset);
    return () => {
      window.removeEventListener('touchstart', start);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', reset);
      setPull(0);
    };
  }, [enabled]);
  return pull;
}
