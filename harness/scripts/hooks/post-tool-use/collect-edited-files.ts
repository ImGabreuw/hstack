import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveHookSessionId } from '../../core/protocol/hook-session.ts';
const MAX_STDIN = 1024 * 1024;
function getAccumFile(rawSessionId: string) {
  const raw =
    rawSessionId ||
    crypto.createHash('sha1').update(process.cwd()).digest('hex').slice(0, 12);
  const sessionId = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return path.join(os.tmpdir(), `claude-edited-${sessionId}.txt`);
}
const JS_TS_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
function appendPath(filePath: string, sessionId: string) {
  if (filePath && JS_TS_EXT.test(filePath)) {
    fs.appendFileSync(getAccumFile(sessionId), filePath + '\n', 'utf8');
  }
}
function run(rawInput: string) {
  try {
    const input = JSON.parse(rawInput);
    const sessionId = resolveHookSessionId(rawInput);
    appendPath(input.tool_input?.file_path, sessionId);
    const edits = input.tool_input?.edits;
    if (Array.isArray(edits)) {
      for (const edit of edits) appendPath(edit?.file_path, sessionId);
    }
  } catch {}
  return rawInput;
}
if (import.meta.main) {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (data.length < MAX_STDIN)
      data += chunk.substring(0, MAX_STDIN - data.length);
  });
  process.stdin.on('end', () => {
    process.stdout.write(run(data));
    process.exit(0);
  });
}
export { run };
