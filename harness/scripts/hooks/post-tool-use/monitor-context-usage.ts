import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  sanitizeSessionId,
  readBridge,
  readContextObservation,
  renameWithRetry,
} from '../../infrastructure/state/session-bridge.ts';
const CONTEXT_WARNING_PCT = 35;
const CONTEXT_CRITICAL_PCT = 25;
const FILES_WARNING_COUNT = 20;
const LOOP_THRESHOLD = 5;
const STALE_SECONDS = 60;
function getWarnPath(sessionId: any) {
  return path.join(os.tmpdir(), `claude-ctx-warn-${sessionId}.json`);
}
function readWarnState(sessionId: string) {
  try {
    return JSON.parse(fs.readFileSync(getWarnPath(sessionId), 'utf8'));
  } catch {
    return { callsSinceWarn: 0, lastSeverity: null, lastKey: null };
  }
}
function writeWarnState(
  sessionId: string,
  state: { callsSinceWarn: number; lastSeverity: null; lastKey: null },
) {
  const target = getWarnPath(sessionId);
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
  try {
    renameWithRetry(tmp, target);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}
function detectLoop(recentTools: any[]) {
  if (!Array.isArray(recentTools) || recentTools.length < LOOP_THRESHOLD) {
    return { detected: false, tool: '', count: 0 };
  }
  const counts: Record<string, any> = {};
  for (const entry of recentTools) {
    const key = `${entry.tool}:${entry.hash}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  for (const [key, count] of Object.entries(counts)) {
    if (count >= LOOP_THRESHOLD) {
      return { detected: true, tool: key.split(':')[0], count };
    }
  }
  return { detected: false, tool: '', count: 0 };
}
function evaluateConditions(
  bridge: {
    context_remaining_pct: any;
    files_modified_count: number;
    recent_tools: any;
  },
  options: { gateActive?: boolean } = {},
) {
  const warnings = [];
  const remaining = bridge.context_remaining_pct;
  const gateActive = options.gateActive === true;
  if (remaining !== null && remaining !== undefined && !gateActive) {
    if (remaining <= CONTEXT_CRITICAL_PCT) {
      warnings.push({
        severity: 3,
        type: 'context',
        dedupeKey: 'context:critical',
        message:
          `CONTEXT CRITICAL: ${remaining}% remaining. Context nearly exhausted. ` +
          'Inform the user that context is low and ask how they want to proceed. ' +
          'Do NOT autonomously save state or write handoff files unless the user asks.',
      });
    } else if (remaining <= CONTEXT_WARNING_PCT) {
      warnings.push({
        severity: 2,
        type: 'context',
        dedupeKey: 'context:warning',
        message:
          `CONTEXT WARNING: ${remaining}% remaining. ` +
          'Be aware that context is getting limited. Avoid starting new complex work.',
      });
    }
  }
  const fileCount = bridge.files_modified_count || 0;
  if (fileCount > FILES_WARNING_COUNT) {
    warnings.push({
      severity: 2,
      type: 'scope',
      dedupeKey: 'scope',
      message:
        `SCOPE WARNING: ${fileCount} files modified this session. ` +
        'Consider whether changes are too scattered.',
    });
  }
  const loop = detectLoop(bridge.recent_tools);
  if (loop.detected) {
    warnings.push({
      severity: 2,
      type: 'loop',
      message:
        `LOOP WARNING: Tool '${loop.tool}' called ${loop.count} times ` +
        'with same parameters in last 5 calls. This may indicate a stuck loop.',
    });
  }
  return warnings.sort((a, b) => b.severity - a.severity);
}
function severityLabel(n: number) {
  if (n >= 3) return 'critical';
  if (n >= 2) return 'warning';
  return 'notice';
}
function run(rawInput: string) {
  try {
    const input = rawInput.trim() ? JSON.parse(rawInput) : {};
    const sessionId =
      sanitizeSessionId(input.session_id) ||
      sanitizeSessionId(process.env.CLAUDE_SESSION_ID);
    if (!sessionId) return rawInput;
    const bridge = readBridge(sessionId);
    if (!bridge) return rawInput;
    const now = Date.now();
    const observation = readContextObservation(sessionId);
    let remaining = bridge.context_remaining_pct;
    if (observation) {
      const age = now - observation.observedAt;
      remaining =
        age >= 0 && age <= STALE_SECONDS * 1000 ? observation.remaining : null;
    } else if (Date.parse(bridge.last_timestamp) < now - STALE_SECONDS * 1000) {
      remaining = null;
    }
    const evalBridge = { ...bridge, context_remaining_pct: remaining };
    const warnings = evaluateConditions(evalBridge, {
      gateActive: false,
    });
    if (warnings.length === 0) {
      const prior = readWarnState(sessionId);
      if (prior.lastKey || prior.lastMessage) {
        writeWarnState(sessionId, {
          callsSinceWarn: 0,
          lastSeverity: null,
          lastKey: null,
        });
      }
      return rawInput;
    }
    const top = warnings.slice(0, 2);
    const message = top.map((w) => w.message).join('\n');
    const dedupeKey = top.map((w) => w.dedupeKey || w.message).join('\n');
    const warnState = readWarnState(sessionId);
    const topSeverity = severityLabel(warnings[0]!.severity);
    const escalatedToCritical =
      topSeverity === 'critical' && warnState.lastSeverity !== 'critical';
    const sameKey = warnState.lastKey === dedupeKey;
    if (sameKey && !escalatedToCritical) {
      return rawInput;
    }
    writeWarnState(sessionId, {
      ...warnState,
      lastSeverity: topSeverity,
      lastKey: dedupeKey,
    });
    const output = {
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: message,
      },
    };
    return JSON.stringify(output);
  } catch {
    return rawInput;
  }
}
if (import.meta.main) {
  let data = '';
  const MAX_STDIN = 1024 * 1024;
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
export { run, evaluateConditions, detectLoop, severityLabel };
