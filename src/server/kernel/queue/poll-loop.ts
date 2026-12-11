/**
 * Serial database poll for work that only the worker executes. `drainOnce` claims and
 * settles at most one item and resolves true when it did work; the loop drains while it
 * does, then waits. Errors are logged without content; persisted task state is the record.
 */
export function startPollLoop(drainOnce: (signal: AbortSignal) => Promise<boolean>, { intervalMs, failure }: { intervalMs: number; failure: string }): { close(): Promise<void> } {
  const controller = new AbortController();
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  const tick = () => {
    if (stopped) return;
    active = (async () => {
      try { while (!stopped && await drainOnce(controller.signal)) { /* drain serially */ } }
      catch { if (!stopped) console.error(failure); }
      finally { if (!stopped) { timer = setTimeout(tick, intervalMs); timer.unref(); } }
    })();
  };
  tick();
  return { async close() { stopped = true; if (timer) clearTimeout(timer); controller.abort(); await active; } };
}
