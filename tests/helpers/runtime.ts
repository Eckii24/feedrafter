import type { AppConfig, ServeConfig } from '../../src/server/kernel/config/config.js';
import { buildApplication } from '../../src/server/composition-root.js';
import type { LocalOverrides } from '../../src/server/local-processing.js';
import { startWorker, type WorkerHandle } from '../../src/server/worker.js';

/** The web process view of a worker configuration: enablement and endpoints only, no secrets. */
export function serveConfig(config: AppConfig): ServeConfig {
  return {
    databaseUrl: config.databaseUrl, origin: config.origin, host: config.host, port: config.port, trustedProxies: config.trustedProxies,
    ...(config.fresh ? { fresh: { baseUrl: config.fresh.baseUrl, email: config.fresh.email } } : {}),
    karakeepEnabled: Boolean(config.karakeep), localProcessingEnabled: Boolean(config.localProcessing),
  };
}

/** Web and worker in one test process, sharing one database, as the two Compose services run them. */
export async function startRuntime(config: AppConfig, overrides?: LocalOverrides): Promise<{ app: Awaited<ReturnType<typeof buildApplication>>['app']; worker: WorkerHandle; close(): Promise<void> }> {
  const worker = await startWorker(config, overrides);
  try {
    const web = await buildApplication(serveConfig(config));
    await web.attached;
    return { app: web.app, worker, async close() { try { await web.close(); } finally { await worker.close(); } } };
  } catch (error) { await worker.close(); throw error; }
}
