import { useEffect, useRef, useState } from 'react';

export type Changes = { all: boolean; ids: Set<string>; activity: boolean };
export type LiveState = 'connecting' | 'open' | 'closed';

/** The server truncates articleIds at 100; a full batch means "anything may have changed". */
const FULL_BATCH = 100;
/** Trailing throttle: at most one flush per second, however many messages arrive. */
const FLUSH_MS = 1000;

const emptyChanges = (): Changes => ({ all: false, ids: new Set(), activity: false });

/**
 * Subscribes to /api/v1/events and coalesces messages. `onChanges` runs at most once per second.
 * A (re)open reports `all` immediately, since messages sent while disconnected are not replayed.
 */
export function useLiveUpdates(onChanges: (changes: Changes) => void): LiveState {
  const [state, setState] = useState<LiveState>('connecting');
  const handler = useRef(onChanges);
  handler.current = onChanges;
  useEffect(() => {
    let pending = emptyChanges();
    let timer: number | undefined;
    let opened = false;
    const flush = () => {
      timer = undefined;
      const changes = pending;
      pending = emptyChanges();
      handler.current(changes);
    };
    const schedule = () => { if (timer === undefined) timer = window.setTimeout(flush, FLUSH_MS); };
    const events = new EventSource('/api/v1/events');
    events.onopen = () => {
      setState('open');
      if (!opened) { opened = true; return; }
      // Reconnect: messages may have been missed, so reload everything once (in place).
      pending = { all: true, ids: new Set(), activity: true };
      if (timer !== undefined) window.clearTimeout(timer);
      flush();
    };
    events.onerror = () => setState(events.readyState === EventSource.CLOSED ? 'closed' : 'connecting');
    events.onmessage = (event: MessageEvent<string>) => {
      let data: { type?: unknown; articleIds?: unknown };
      try { data = JSON.parse(event.data) as typeof data; } catch { pending.all = true; schedule(); return; }
      if (data.type !== 'activity.changed') { pending.all = true; schedule(); return; }
      pending.activity = true;
      const ids = Array.isArray(data.articleIds) ? data.articleIds.filter((id): id is string => typeof id === 'string') : [];
      if (!Array.isArray(data.articleIds) || ids.length >= FULL_BATCH) pending.all = true;
      for (const id of ids) pending.ids.add(id);
      schedule();
    };
    return () => {
      events.close();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
  return state;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}
