import { spawnSync } from 'node:child_process';

// Runs a command and throws unless it exits 0. `input`, when given, is written to its stdin.
export function run(
  command: string,
  args: string[],
  cwd: string,
  input?: string,
): void {
  const result = spawnSync(command, args, {
    cwd,
    input,
    stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status}`,
    );
  }
}
