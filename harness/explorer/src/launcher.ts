import { spawn } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '@harness/utils/config';

// The Explorer runs only when asked: `open` starts it in the background if needed, `stop` ends it.
const settings = config();
const explorerPort = Number(process.env.HARNESS_EXPLORER_PORT ?? 4173);
const explorerPidPath = join(settings.stateDir, 'explorer.pid');
const explorerLogPath = join(settings.stateDir, 'explorer.log');
const url = `http://127.0.0.1:${explorerPort}`;

async function explorerResponds(): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(500) });
    return true;
  } catch {
    return false;
  }
}

async function waitUntilResponds(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await explorerResponds()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Explorer did not respond at ${url}. See ${explorerLogPath}`);
}

function onPath(name: string): boolean {
  return (process.env.PATH ?? '').split(delimiter).some((dir) => {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

function openBrowser(target: string): void {
  const openers =
    process.platform === 'darwin'
      ? ['open']
      : ['wslview', 'xdg-open', 'explorer.exe'];
  const opener = openers.find(onPath);
  if (!opener) return;
  const child = spawn(opener, [target], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

async function open(): Promise<void> {
  if (!(await explorerResponds())) {
    mkdirSync(settings.stateDir, { recursive: true, mode: 0o700 });
    const log = openSync(explorerLogPath, 'a', 0o600);
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./start.ts', import.meta.url))],
      {
        detached: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, HARNESS_EXPLORER_PORT: String(explorerPort) },
      },
    );
    closeSync(log);
    child.unref();
    if (child.pid === undefined)
      throw new Error('Explorer could not be started');
    writeFileSync(explorerPidPath, String(child.pid), { mode: 0o600 });
    await waitUntilResponds(30_000);
    process.stdout.write(
      `Explorer started in the background (pid ${child.pid}). Stop it with: bun run explorer:stop\n`,
    );
  }

  process.stdout.write(`${url}\n`);
  openBrowser(url);
}

function stop(): void {
  let pid: number;
  try {
    pid = Number(readFileSync(explorerPidPath, 'utf8'));
  } catch {
    process.stdout.write('Explorer is not running.\n');
    return;
  }
  // The Explorer is a process group leader, so the group takes down the Next.js child too.
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {}
  }
  rmSync(explorerPidPath, { force: true });
  process.stdout.write('Explorer stopped.\n');
}

const command = process.argv[2];
if (command === 'open') {
  await open();
} else if (command === 'stop') {
  stop();
} else {
  process.stderr.write('usage: launcher.ts open | stop\n');
  process.exitCode = 2;
}
