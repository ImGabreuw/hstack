import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
const SERVER_TIMEOUT_MS = 1000;
const MAX_ITEMS_REPORTED = 20;
const SESSION_KEY_PATTERN = /^[a-f0-9]{12}$/;
const LOOPBACK_HOST = '127.0.0.1';
function validServerPort(port: number) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
function validSessionKey(key: string) {
  return typeof key === 'string' && SESSION_KEY_PATTERN.test(key);
}
function claudeConfigDir() {
  return (
    require('../../infrastructure/claude-home.ts') as typeof import('../../infrastructure/claude-home.ts')
  ).resolveClaudeHome();
}
function stateDir() {
  const override = process.env.CLAUDE_PLAN_CANVAS_STATE_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(claudeConfigDir(), 'plan-canvas');
}
function readState() {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(stateDir(), 'sessions.json'), 'utf8'),
    );
    return parsed && typeof parsed === 'object' && parsed.sessions
      ? parsed
      : null;
  } catch {
    return null;
  }
}
function readServerPort() {
  try {
    const info = JSON.parse(
      fs.readFileSync(path.join(stateDir(), 'server.json'), 'utf8'),
    );
    return info && !Array.isArray(info) && validServerPort(info.port)
      ? info.port
      : undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? null
      : undefined;
  }
}
function isInside(dir: string, file: string) {
  if (!dir) return true;
  const base = path.resolve(dir);
  const target = path.resolve(file);
  return target === base || target.startsWith(base + path.sep);
}
function deliverable(session: {
  status: string;
  mode: string;
  pendingFeedback: any[];
}) {
  if (session.status !== 'ended') return true;
  return (
    session.mode === 'ui' &&
    session.pendingFeedback.some(
      (item: { kind: string }) => item && item.kind === 'finish',
    )
  );
}
function pendingSessions(
  state: { sessions: any },
  cwd: any,
  env = process.env,
) {
  const scopeAll =
    String(env.CLAUDE_PLAN_CANVAS_STOP_SCOPE || '')
      .trim()
      .toLowerCase() === 'all';
  return Object.values<Record<string, any>>((state && state.sessions) || {})
    .filter(
      (session: { key?: any; file?: any }) =>
        session &&
        validSessionKey(session.key) &&
        typeof session.file === 'string' &&
        session.file.length > 0,
    )
    .filter(
      (session) =>
        Array.isArray((session as { pendingFeedback: any }).pendingFeedback) &&
        (session as { pendingFeedback: any }).pendingFeedback.length > 0,
    )
    .filter(
      deliverable as unknown as (
        value: unknown,
        index: number,
        array: unknown[],
      ) => value is unknown,
    )
    .filter((session) =>
      scopeAll ? true : isInside(cwd, (session as { file: string }).file),
    )
    .sort((a, b) =>
      String((a as { updatedAt: any }).updatedAt || '').localeCompare(
        String((b as { updatedAt: any }).updatedAt || ''),
      ),
    );
}
function requestServer(
  port: any,
  key: any,
  method: string,
  requestPath: string,
  body?: string | undefined,
) {
  if (!validServerPort(port) || !validSessionKey(key))
    return Promise.resolve(null);
  return new Promise<Record<string, any> | null>((resolve) => {
    const timer = setTimeout(() => {
      req.destroy();
      finish(null);
    }, SERVER_TIMEOUT_MS);
    timer.unref();
    const finish = (value: Record<string, any> | null) => {
      clearTimeout(timer);
      resolve(value);
    };
    const req = http.request(
      {
        host: LOOPBACK_HOST,
        port,
        method,
        path: requestPath,
        agent: false,
      },
      (res: any) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish({ __httpError: true });
          return;
        }
        res.on('close', () => finish(null));
        let data = '';
        res.on('data', (chunk: any) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            finish(JSON.parse(data.trim() || '{}'));
          } catch {
            finish(null);
          }
        });
      },
    );
    req.setTimeout(SERVER_TIMEOUT_MS, () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
    req.end(body);
  });
}
async function readViaServer(port: any, key: any) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const claimId = crypto.randomBytes(16).toString('hex');
    const parsed = await requestServer(
      port,
      key,
      'GET',
      `/api/await?key=${key}&timeoutMs=0&hook=deliver-pending-plan-feedback&claimId=${claimId}`,
    );
    if (
      parsed &&
      parsed.status === 'feedback' &&
      Array.isArray(parsed.items) &&
      (parsed.claimId === claimId || parsed.claimId === undefined)
    )
      return parsed;
    if (parsed !== null) return null;
    const aborted = await requestServer(
      port,
      key,
      'POST',
      `/api/session/${key}/aborted`,
      JSON.stringify({ claimId }),
    );
    if (
      !aborted ||
      aborted.status !== 'ok' ||
      !Number.isInteger(aborted.requeued)
    )
      return null;
  }
  return null;
}
function confirmViaServer(
  port: any,
  key: any,
  result: { items: any[]; claimId: any },
) {
  const ids = result.items
    .map((item: { id: any }) => item && item.id)
    .filter((id: any) => typeof id === 'string');
  return requestServer(
    port,
    key,
    'POST',
    `/api/session/${key}/delivered`,
    JSON.stringify({ ids, claimId: result.claimId }),
  );
}
function drainViaFile(key: string) {
  const file = path.join(stateDir(), 'sessions.json');
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    const session = state.sessions && state.sessions[key];
    if (
      !session ||
      !Array.isArray(session.pendingFeedback) ||
      session.pendingFeedback.length === 0
    ) {
      return null;
    }
    const items = session.pendingFeedback;
    const sessionEnded = session.status === 'ended';
    session.pendingFeedback = [];
    if (!sessionEnded) session.status = 'open';
    session.updatedAt = new Date().toISOString();
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
    return { status: 'feedback', items, sessionEnded };
  } catch {
    return null;
  }
}
function describeItem(item: {
  kind: string;
  verdict: string;
  text: any;
  anchor: { snippet?: any; selector?: any };
  editCount: any;
  edits: string | any[];
  exportPath: any;
  editsPath: any;
}) {
  if (!item || typeof item !== 'object') return null;
  if (item.kind === 'verdict') {
    const label =
      item.verdict === 'approve' ? 'APPROVED the plan' : 'REQUESTED CHANGES';
    return item.text ? `${label}: ${item.text}` : label;
  }
  if (item.kind === 'annotation') {
    const anchor = item.anchor || {};
    const where = anchor.snippet || anchor.selector || 'the artifact';
    return item.text ? `on "${where}": ${item.text}` : null;
  }
  if (item.kind === 'finish' || item.kind === 'edits') {
    const count =
      Number(item.editCount) ||
      (Array.isArray(item.edits) ? item.edits.length : 0);
    const label =
      item.kind === 'finish'
        ? 'SAVED AND FINISHED'
        : 'APPLIED EDITS TO THE PREVIEW';
    const where = [
      item.exportPath ? `final markup: ${item.exportPath}` : null,
      item.editsPath ? `edit log: ${item.editsPath}` : null,
    ]
      .filter(Boolean)
      .join(', ');
    return `${label} (${count} edit${count === 1 ? '' : 's'})${where ? ` - ${where}` : ''}${item.text ? `: ${item.text}` : ''}`;
  }
  if (item.kind === 'chat' && item.anchor && item.text) {
    const where = item.anchor.snippet || item.anchor.selector;
    return where ? `on "${where}": ${item.text}` : item.text;
  }
  return item.text || null;
}
function buildReason(delivered: any[]) {
  const allUi =
    delivered.length > 0 &&
    delivered.every((entry: { mode: string }) => entry.mode === 'ui');
  const lines = [
    `${allUi ? 'UI Canvas' : 'Plan Canvas'}: the human sent feedback in the browser that was never delivered to you.`,
    'Handle it now instead of ending the turn.',
    '',
  ];
  for (const entry of delivered) {
    const bin = entry.mode === 'ui' ? 'ecc-ui-canvas' : 'ecc-plan-canvas';
    lines.push(`Artifact: ${entry.file}`);
    for (const text of entry.messages.slice(0, MAX_ITEMS_REPORTED))
      lines.push(`  - ${text}`);
    const extra = entry.messages.length - MAX_ITEMS_REPORTED;
    if (extra > 0) lines.push(`  - (+${extra} more)`);
    if (entry.sessionEnded && entry.mode === 'ui') {
      lines.push(
        '  The user saved and finished (or ended) this preview after sending. Read the exported markup',
      );
      lines.push(
        '  named above, reproduce that exact design in the real component, and report back in your',
      );
      lines.push('  normal reply; do not reopen the canvas.');
    } else if (entry.sessionEnded) {
      lines.push(
        '  The user ended this review after sending. Address the feedback and report back in',
      );
      lines.push('  your normal reply; do not reopen the canvas.');
    } else {
      lines.push(
        '  Reply IN THE CANVAS so the human sees it, and keep listening, with one command:',
      );
      if (
        typeof entry.key === 'string' &&
        entry.key.length === 12 &&
        /^[a-f0-9]{12}$/.test(entry.key)
      ) {
        lines.push(
          `    ${bin} await --session-key ${entry.key} --reply "<what you did>"`,
        );
      } else {
        lines.push(
          '  Resume information is unavailable; inspect canvas pending sessions for a valid session key.',
        );
      }
    }
    lines.push('');
  }
  lines.push(
    'Run that await in the background so the next message reaches you without another Stop.',
  );
  return lines.join('\n');
}
async function collectDeliveries(sessions: unknown[], port: any) {
  const delivered = [];
  const confirmations = [];
  const deadline = Number(process.env.CLAUDE_HOOK_DEADLINE_MS);
  for (const session of sessions) {
    const reserve = port ? 3 * SERVER_TIMEOUT_MS : 0;
    if (
      Number.isSafeInteger(deadline) &&
      deadline > 0 &&
      deadline - Date.now() <= reserve
    )
      break;
    const result: Record<string, any> | null = port
      ? await readViaServer(port, (session as { key: any }).key)
      : drainViaFile((session as { key: string }).key);
    if (!result) continue;
    if (port) confirmations.push([(session as { key: any }).key, result]);
    const messages = result.items.map(describeItem).filter(Boolean);
    if (messages.length === 0) continue;
    delivered.push({
      key: (session as { key: any }).key,
      file: (session as { file: any }).file,
      mode: (session as { mode: any }).mode === 'ui' ? 'ui' : 'plan',
      messages,
      sessionEnded: Boolean(result.sessionEnded),
    });
  }
  await Promise.all(
    confirmations.map(([key, result]) => confirmViaServer(port, key, result)),
  );
  return delivered;
}
async function run(rawInput: any) {
  const passThrough = { stdout: rawInput || '', exitCode: 0 };
  let payload: { stop_hook_active?: any; cwd?: any } = {};
  try {
    payload = JSON.parse(rawInput || '{}');
  } catch {
    return passThrough;
  }
  if (payload.stop_hook_active) return passThrough;
  const state = readState();
  if (!state) return passThrough;
  const sessions = pendingSessions(state, payload.cwd || process.cwd());
  if (sessions.length === 0) return passThrough;
  const port = readServerPort();
  if (port === undefined) return passThrough;
  const delivered = await collectDeliveries(sessions, port);
  if (delivered.length === 0) return passThrough;
  return {
    stdout: JSON.stringify({
      decision: 'block',
      reason: buildReason(delivered),
    }),
    exitCode: 0,
  };
}
export {
  run,
  pendingSessions,
  describeItem,
  buildReason,
  drainViaFile,
  readViaServer,
};
if (import.meta.main) {
  process.env.CLAUDE_HOOK_DEADLINE_MS ||= String(Date.now() + 29500);
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run);
}
