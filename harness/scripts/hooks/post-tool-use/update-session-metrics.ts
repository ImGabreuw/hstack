import crypto from 'node:crypto';
import {
  sanitizeSessionId,
  readBridge,
  writeBridgeAtomic,
} from '../../infrastructure/state/session-bridge.ts';
const MAX_STDIN = 1024 * 1024;
const MAX_FILES_TRACKED = 200;
const RECENT_TOOLS_SIZE = 5;
function stableStringify(value: unknown, depth = 0): string {
  if (depth > 4) return '[depth-limit]';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item, depth + 1)).join(',')}]`;
  }
  return `{${Object.keys(value)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${stableStringify((value as Record<string, any>)[key], depth + 1)}`,
    )
    .join(',')}}`;
}
function hashToolCall(
  toolName: string,
  toolInput: {
    command: any;
    notebook_path: any;
    cell_id: any;
    new_source: any;
    edit_mode: any;
    cell_type: any;
    file_path: any;
    old_string: any;
    new_string: any;
    content: any;
    edits: any;
  },
) {
  const name = String(toolName || '');
  let key = '';
  if (name === 'Bash') {
    key = crypto
      .createHash('sha256')
      .update(String(toolInput?.command || ''))
      .digest('hex');
  } else if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) {
    key = crypto
      .createHash('sha256')
      .update(
        stableStringify(
          name === 'NotebookEdit'
            ? {
                notebook_path: toolInput?.notebook_path,
                cell_id: toolInput?.cell_id,
                new_source: toolInput?.new_source,
                edit_mode: toolInput?.edit_mode,
                cell_type: toolInput?.cell_type,
              }
            : {
                file_path: toolInput?.file_path,
                old_string: toolInput?.old_string,
                new_string: toolInput?.new_string,
                content: toolInput?.content,
                edits: toolInput?.edits,
              },
        ),
      )
      .digest('hex');
  } else {
    key = stableStringify(toolInput || {});
  }
  return crypto
    .createHash('sha256')
    .update(`${name}:${key}`)
    .digest('hex')
    .slice(0, 8);
}
function extractFilePaths(
  toolName: string,
  toolInput: { notebook_path: any; file_path: any; edits: any },
) {
  const paths: string[] = [];
  if (!toolInput || typeof toolInput !== 'object') return paths;
  const fp = /^NotebookEdit$/i.test(toolName)
    ? toolInput.notebook_path
    : toolInput.file_path;
  if (fp && typeof fp === 'string') paths.push(fp);
  const edits = toolInput.edits;
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      if (edit?.file_path && typeof edit.file_path === 'string') {
        paths.push(edit.file_path);
      }
    }
  }
  return paths;
}
function run(rawInput: string) {
  try {
    const input = rawInput.trim() ? JSON.parse(rawInput) : {};
    const toolName = String(input.tool_name || '');
    const toolInput = input.tool_input || {};
    const sessionId =
      sanitizeSessionId(input.session_id) ||
      sanitizeSessionId(process.env.CLAUDE_SESSION_ID);
    if (!sessionId) return rawInput;
    const now = new Date().toISOString();
    const bridge = readBridge(sessionId) || {
      session_id: sessionId,
      total_input_tokens: 0,
      total_output_tokens: 0,
      tool_count: 0,
      files_modified_count: 0,
      files_modified: [],
      recent_tools: [],
      first_timestamp: now,
      last_timestamp: now,
      context_remaining_pct: null,
    };
    bridge.tool_count = (bridge.tool_count || 0) + 1;
    bridge.last_timestamp = now;
    if (!bridge.first_timestamp) bridge.first_timestamp = now;
    const isWriteOp = /^(Write|Edit|MultiEdit|NotebookEdit)$/i.test(toolName);
    if (isWriteOp) {
      const newPaths = extractFilePaths(toolName, toolInput);
      const existing = new Set(bridge.files_modified || []);
      for (const p of newPaths) {
        if (existing.size < MAX_FILES_TRACKED && !existing.has(p)) {
          existing.add(p);
        }
      }
      bridge.files_modified = [...existing];
      bridge.files_modified_count = existing.size;
    }
    const recent = bridge.recent_tools || [];
    recent.push({ tool: toolName, hash: hashToolCall(toolName, toolInput) });
    if (recent.length > RECENT_TOOLS_SIZE) recent.shift();
    bridge.recent_tools = recent;
    delete bridge.total_cost_usd;
    writeBridgeAtomic(sessionId, bridge);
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
export { run, hashToolCall, extractFilePaths, stableStringify };
