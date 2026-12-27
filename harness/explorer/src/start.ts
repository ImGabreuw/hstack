import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const rootFlag = args.indexOf('--root');
// The graph shows the harness repository by default. Pass `--root ~/.claude` to inspect a config directory.
const root = resolve(
  rootFlag >= 0
    ? (args[rootFlag + 1] ?? homedir())
    : fileURLToPath(new URL('../../..', import.meta.url)),
);
const port = process.env.HARNESS_EXPLORER_PORT ?? '4173';
const allowExternalSymlinks = args.includes('--allow-external-symlinks');
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');

const server = spawn(
  'node',
  [nextBin, 'dev', '--hostname', '127.0.0.1', '--port', port],
  {
    cwd: projectRoot,
    env: {
      ...process.env,
      HARNESS_GRAPH_ROOT: root,
      HARNESS_EXPLORER_ALLOW_EXTERNAL_SYMLINKS: allowExternalSymlinks
        ? '1'
        : '0',
    },
    stdio: 'inherit',
  },
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.kill(signal));
}

server.on('error', (error) => {
  process.stderr.write(`Unable to start Next.js: ${error.message}\n`);
  process.exitCode = 1;
});

server.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
