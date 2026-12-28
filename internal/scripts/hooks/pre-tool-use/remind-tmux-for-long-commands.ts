const MAX_STDIN = 1024 * 1024;
import { buildPreToolUseAdditionalContext } from '../../core/protocol/build-pre-tool-feedback.ts';
let raw = '';
function run(rawInput: string) {
  try {
    const input =
      typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    const cmd = String(input.tool_input?.command || '');
    if (
      process.platform !== 'win32' &&
      !process.env.TMUX &&
      /(npm (install|test)|pnpm (install|test)|yarn (install|test)|bun (install|test)|cargo build|make\b|docker\b|pytest|vitest|playwright)/.test(
        cmd,
      )
    ) {
      return {
        additionalContext: [
          '[Hook] Consider running in tmux for session persistence',
          '[Hook] tmux new -s dev  |  tmux attach -t dev',
        ],
        exitCode: 0,
      };
    }
  } catch {}
  return typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput);
}
if (import.meta.main) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (raw.length < MAX_STDIN) {
      const remaining = MAX_STDIN - raw.length;
      raw += chunk.substring(0, remaining);
    }
  });
  process.stdin.on('end', () => {
    const result = run(raw);
    if (result && typeof result === 'object') {
      if ('stderr' in result && result.stderr) {
        process.stderr.write(`${result.stderr}\n`);
      }
      if (Object.prototype.hasOwnProperty.call(result, 'additionalContext')) {
        process.stdout.write(
          buildPreToolUseAdditionalContext(result.additionalContext),
        );
      } else {
        process.stdout.write(
          String(('stdout' in result && result.stdout) || ''),
        );
      }
      process.exitCode = Number.isInteger(result.exitCode)
        ? result.exitCode
        : 0;
      return;
    }
    process.stdout.write(String(result));
  });
}
export { run };
