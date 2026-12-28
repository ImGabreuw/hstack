import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDevServerCommand } from '../../core/policies/shell/dev-command.ts';
const MAX_STDIN = 1024 * 1024;
let data = '';
function mayRunChildProcess(command: any, platform = process.platform) {
  return platform !== 'win32' && isDevServerCommand(command);
}
function run(rawInput: string) {
  try {
    const input =
      typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    const cmd = input.tool_input?.command || '';
    if (isDevServerCommand(cmd)) {
      const rawName = path.basename(process.cwd());
      const sessionName = rawName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'dev';
      if (process.platform === 'win32') {
        if (
          !/^[\w@.,:=+/ -]+$/.test(cmd) ||
          !/^\s*(npm|pnpm|yarn|bun|npx)\s/.test(cmd)
        )
          return JSON.stringify(input);
        return JSON.stringify({
          ...input,
          tool_input: {
            ...input.tool_input,
            command: `start "DevServer ${sessionName}" cmd //k "${cmd}"`,
          },
        });
      } else {
        const tmuxCheck = spawnSync('which', ['tmux'], { encoding: 'utf8' });
        if (tmuxCheck.status === 0) {
          const escapedCmd = cmd.replace(/'/g, "'\\''");
          const transformedCmd = `SESSION="${sessionName}"; if tmux has-session -t "=$SESSION" 2>/dev/null; then echo "[Hook] tmux session '${sessionName}' already exists; inspect it before starting another server." >&2; exit 1; fi; tmux new-session -d -s "$SESSION" '${escapedCmd}' && echo "[Hook] Dev server started in tmux session '${sessionName}'. View logs: tmux capture-pane -t ${sessionName} -p -S -100"`;
          return JSON.stringify({
            ...input,
            tool_input: {
              ...input.tool_input,
              command: transformedCmd,
            },
          });
        }
      }
    }
    return JSON.stringify(input);
  } catch {
    return typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput);
  }
}
if (import.meta.main) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (data.length < MAX_STDIN) {
      const remaining = MAX_STDIN - data.length;
      data += chunk.substring(0, remaining);
    }
  });
  process.stdin.on('end', () => {
    process.stdout.write(run(data));
    process.exit(0);
  });
}
export { run, mayRunChildProcess };
