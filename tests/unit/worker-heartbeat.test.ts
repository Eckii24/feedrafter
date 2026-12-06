import { afterEach, describe, expect, it, vi } from 'vitest';
import { startWorkerHeartbeat } from '../../src/server/adapters/postgres/worker-heartbeat.js';

const isBeat = (text: string) => text.startsWith('update worker_heartbeats');

describe('worker heartbeat over the lock connection', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('reports lock loss once when a beat fails, then stops beating', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = false;
    const beats: string[] = [];
    const lock = { query: vi.fn(async (text: string) => {
      if (!isBeat(text)) return { rows: [], rowCount: 1 };
      beats.push(text);
      if (broken) throw new Error('terminated');
      return { rows: [], rowCount: 1 };
    }) };
    const onLost = vi.fn();
    const heartbeat = await startWorkerHeartbeat(lock as never, 'enabled', onLost, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onLost).not.toHaveBeenCalled();
    broken = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(onLost).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(beats).toHaveLength(2);
    heartbeat.close();
  });

  it('treats a beat that never answers as lost after the timeout', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const lock = { query: vi.fn((text: string) => isBeat(text) ? new Promise<never>(() => {}) : Promise.resolve({ rows: [], rowCount: 1 })) };
    const onLost = vi.fn();
    const heartbeat = await startWorkerHeartbeat(lock as never, 'disabled', onLost, 1000);
    await vi.advanceTimersByTimeAsync(1000 + 9_000);
    expect(onLost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onLost).toHaveBeenCalledTimes(1);
    heartbeat.close();
  });

  it('does not report loss after a deliberate close', async () => {
    vi.useFakeTimers();
    const lock = { query: vi.fn(async (text: string) => { if (isBeat(text)) throw new Error('terminated'); return { rows: [], rowCount: 1 }; }) };
    const onLost = vi.fn();
    const heartbeat = await startWorkerHeartbeat(lock as never, 'enabled', onLost, 1000);
    heartbeat.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(onLost).not.toHaveBeenCalled();
  });
});
