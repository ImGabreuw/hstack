import { readFile } from '../../infrastructure/utils.ts';
const MAX_DIRECT_STDIN_BYTES = 16 * 1024 * 1024;
function run(data: string) {
  const warnings = [];
  try {
    const input = JSON.parse(data);
    const filePath = input.tool_input?.file_path;
    if (filePath && /\.(ts|tsx|js|jsx)$/.test(filePath)) {
      const content = readFile(filePath);
      if (content) {
        const matches = content
          .split('\n')
          .map((line: string, index: number) => ({ line, index }))
          .filter((item: any) => /console\.log/.test(item.line))
          .map((item: any) => `${item.index + 1}: ${item.line.trim()}`);
        if (matches.length > 0) {
          warnings.push(`[Hook] WARNING: console.log found in ${filePath}`);
          warnings.push(...matches.slice(0, 5));
          warnings.push('[Hook] Remove console.log before committing');
        }
      }
    }
  } catch {}
  return {
    stdout: data,
    stderr: warnings.join('\n'),
    exitCode: 0,
  };
}
if (import.meta.main) {
  let data = '';
  let stdinBytes = 0;
  let oversized = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (oversized) return;
    stdinBytes += Buffer.byteLength(chunk, 'utf8');
    if (stdinBytes > MAX_DIRECT_STDIN_BYTES) {
      data = '';
      oversized = true;
      return;
    }
    data += chunk;
  });
  process.stdin.on('end', () => {
    if (oversized) {
      process.exitCode = 0;
      return;
    }
    const result = run(data);
    if (result.stderr) process.stderr.write(`${result.stderr}\n`);
    process.stdout.write(result.stdout);
    process.exitCode = result.exitCode;
  });
}
export { run };
