import { spawnSync } from 'node:child_process';
import { log } from '../../infrastructure/utils.ts';
const TITLE = 'Claude Code';
const MAX_BODY_LENGTH = 100;
function extractSummary(message: string) {
  if (typeof message !== 'string') return 'Done';
  const firstLine = message
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return 'Done';
  return firstLine.length > MAX_BODY_LENGTH
    ? firstLine.slice(0, MAX_BODY_LENGTH) + '...'
    : firstLine;
}
function run(raw: string) {
  const mac = process.platform === 'darwin';
  if (!mac && process.platform !== 'linux') return raw;
  try {
    const input = JSON.parse(raw);
    const summary = extractSummary(input.last_assistant_message);
    // argv keeps the message out of the AppleScript source, so it cannot be executed.
    const [command, args] = mac
      ? [
          'osascript',
          [
            '-e',
            'on run argv',
            '-e',
            'display notification (item 1 of argv) with title (item 2 of argv)',
            '-e',
            'end run',
            summary,
            TITLE,
          ],
        ]
      : ['notify-send', ['--', TITLE, summary]];
    const result = spawnSync(command, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: 5000,
    });
    if (
      (result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
    ) {
      log(`[DesktopNotify] ${command} unavailable; skipping notification`);
    } else if (result.error || result.status !== 0) {
      log(
        '[DesktopNotify] Linux notification unavailable; skipping notification',
      );
    }
  } catch {}
  return raw;
}
export { run, extractSummary };
if (import.meta.main)
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run);
