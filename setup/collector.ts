import { run } from './run.ts';

export function installCollector(hstack: string): void {
  run('bun', ['collector/service/install.ts'], hstack);
}

// The collector is up when its health route answers ok. Waits up to 15 seconds.
export async function waitForCollector(port: string): Promise<void> {
  const url = `http://127.0.0.1:${port}/health`;
  const deadline = Date.now() + 15_000;
  let last = 'no response';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      const body = (await response.json()) as { ok?: boolean };
      if (response.ok && body.ok === true) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = (error as Error).message;
    }
    await Bun.sleep(500);
  }
  throw new Error(
    `${url} did not report ok (${last}). Logs: journalctl --user -u hstack-collector.service (Linux), or ~/.local/state/hstack-bun/collector.log (macOS)`,
  );
}
