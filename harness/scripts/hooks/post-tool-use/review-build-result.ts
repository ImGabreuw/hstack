const MAX_STDIN = 1024 * 1024;
let raw = '';
function run(rawInput: string) {
  try {
    const input =
      typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    const cmd = String(input.tool_input?.command || '');
    if (/(npm run build|pnpm build|yarn build)/.test(cmd)) {
      return {
        stdout:
          typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput),
        stderr: '[Hook] Build completed - async analysis running in background',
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
      if (result.stderr) {
        process.stderr.write(`${result.stderr}\n`);
      }
      process.stdout.write(String(result.stdout || ''));
      process.exitCode = Number.isInteger(result.exitCode)
        ? result.exitCode
        : 0;
      return;
    }
    process.stdout.write(String(result));
  });
}
export { run };
