import { expect, it, vi } from 'vitest';
import { buildHttpApp, type HttpDependencies } from '../../src/server/http/app.js';
const article = '00000000-0000-4000-8000-000000000001';
const failed = '00000000-0000-4000-8000-000000000002';
const task = '00000000-0000-4000-8000-000000000003';
it('requires an exact failed task and explicitly admits only that retry', async () => {
  const retryFailed = vi.fn().mockResolvedValue({ result: 'ok', task: { id: task, scoreTargetId: failed, generation: 2, state: 'queued', result: { secret: true } } });
  const app = await buildHttpApp({ db: {}, pool: {}, origin: 'http://localhost:3000', trustedProxies: [], retryScore: retryFailed } as unknown as HttpDependencies);
  const post = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/v1/articles/${article}/scores/retry`, headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, payload });
  try {
    expect((await post({})).statusCode).toBe(400);
    expect((await post({ failedTaskId: failed, extra: true })).statusCode).toBe(400);
    const response = await post({ failedTaskId: failed });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ result: 'ok', task: { taskId: task, scoreTargetId: failed, generation: 2, state: 'queued' } });
    expect(retryFailed).toHaveBeenCalledExactlyOnceWith(article, failed);
    retryFailed.mockResolvedValue({ result: 'not_eligible' });
    expect((await post({ failedTaskId: failed })).json()).toEqual({ result: 'not_eligible' });
  } finally { await app.close(); }
});
it('rejects retries when local score processing is unavailable', async () => {
  const app = await buildHttpApp({ db: {}, pool: {}, origin: 'http://localhost:3000', trustedProxies: [] } as unknown as HttpDependencies);
  try { expect((await app.inject({ method: 'POST', url: `/api/v1/articles/${article}/scores/retry`, headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, payload: { failedTaskId: failed } })).statusCode).toBe(503); }
  finally { await app.close(); }
});
