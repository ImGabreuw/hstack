import { config } from '@hstack/utils/config';
import { SourceStore } from '@hstack/storage/bun';
import { pruneSource } from '@hstack/storage/source';
import { syncTranscripts } from './transcripts.ts';
import { processUsageQueue, pruneUsage } from './usage/rebuild.ts';
import { createFetchHandler } from './http.ts';

const maxRequestBodySize = 4 * 1024 * 1024;
const pruneIntervalMs = 60 * 60 * 1000;
const transcriptSyncIntervalMs = 10 * 1000;

const settings = config();
if (!settings.telemetryEnabled) process.exit(0);

const source = new SourceStore(settings.stateDir);
const port = Number(process.env.HSTACK_COLLECTOR_PORT ?? 4318);
const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  maxRequestBodySize,
  fetch: createFetchHandler(source),
});

function prune(): void {
  try {
    pruneSource(source.db, settings.sourceRetentionDays);
    pruneUsage(source.db, settings.usageRetentionDays);
  } catch (error) {
    process.stderr.write(`Collector retention cleanup failed: ${String(error)}\n`);
  }
}

// Ingests new transcript lines, then rebuilds the usage tables of every session with new data.
function processTelemetryOnInterval(): void {
  try {
    syncTranscripts(source.db, settings.claudeProjectsDir);
    processUsageQueue(source.db);
  } catch (error) {
    process.stderr.write(`Collector processing failed: ${String(error)}\n`);
  }
}

prune();
processTelemetryOnInterval();
const pruneTimer = setInterval(prune, pruneIntervalMs);
const transcriptTimer = setInterval(
  processTelemetryOnInterval,
  transcriptSyncIntervalMs,
);

async function shutdown(): Promise<void> {
  clearInterval(pruneTimer);
  clearInterval(transcriptTimer);

  try {
    await server.stop();
  } finally {
    source.close();
  }
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.stdout.write(`Hstack collector: http://127.0.0.1:${server.port}\n`);
