import { config } from '@harness/utils/config';
import { Store } from '@harness/storage/bun';
import { pruneTelemetry } from '@harness/storage/telemetry';
import { createFetchHandler } from './http.ts';

const maxRequestBodySize = 4 * 1024 * 1024;
const pruneIntervalMs = 60 * 60 * 1000;

const settings = config();
if (!settings.telemetryEnabled) process.exit(0);

const store = new Store(settings.stateDir);
const port = Number(process.env.HARNESS_COLLECTOR_PORT ?? 4318);
const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  maxRequestBodySize,
  fetch: createFetchHandler(store),
});

function pruneOnInterval(): void {
  try {
    pruneTelemetry(store, settings.telemetryRetentionDays);
  } catch (error) {
    process.stderr.write(
      `Collector retention cleanup failed: ${String(error)}\n`,
    );
  }
}

pruneTelemetry(store, settings.telemetryRetentionDays);
const timer = setInterval(pruneOnInterval, pruneIntervalMs);

async function shutdown(): Promise<void> {
  clearInterval(timer);

  try {
    await server.stop();
  } finally {
    store.close();
  }
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.stdout.write(`Harness collector: http://127.0.0.1:${server.port}\n`);
