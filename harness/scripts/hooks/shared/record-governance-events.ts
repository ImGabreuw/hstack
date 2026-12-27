import crypto from 'node:crypto';
import {
  getHookEventName,
  getToolResultText,
} from '../../infrastructure/hook-input.ts';
const MAX_STDIN = 1024 * 1024;
const SECRET_PATTERNS = [
  { name: 'aws_key', pattern: /(?:AKIA|ASIA)[A-Z0-9]{16}/i },
  {
    name: 'generic_secret',
    pattern: /(?:secret|password|token|api[_-]?key)\s*[:=]\s*["'][^"']{8,}/i,
  },
  {
    name: 'private_key',
    pattern: /-----BEGIN (?:RSA |EC |DSA )?PRIVATE KEY-----/,
  },
  {
    name: 'jwt',
    pattern: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
  { name: 'github_token', pattern: /gh[pousr]_[A-Za-z0-9_]{36,}/ },
];
const SECURITY_RELEVANT_TOOLS = new Set(['Bash']);
const APPROVAL_COMMANDS = [
  /git\s+push\s+.*--force/,
  /git\s+reset\s+--hard/,
  /rm\s+-rf?\s/,
  /DROP\s+(?:TABLE|DATABASE)/i,
  /DELETE\s+FROM\s+\w+\s*(?:;|$)/i,
];
const SENSITIVE_PATHS = [
  /\.env(?:\.|$)/,
  /credentials/i,
  /secrets?\./i,
  /\.pem$/,
  /\.key$/,
  /id_rsa/,
];
function generateEventId() {
  return `gov-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}
function detectSecrets(text: string) {
  if (!text || typeof text !== 'string') return [];
  const findings = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      findings.push({ name });
    }
  }
  return findings;
}
function detectApprovalRequired(command: string) {
  if (!command || typeof command !== 'string') return [];
  const findings = [];
  for (const pattern of APPROVAL_COMMANDS) {
    if (pattern.test(command)) {
      findings.push({ pattern: pattern.source });
    }
  }
  return findings;
}
function detectSensitivePath(filePath: string) {
  if (!filePath || typeof filePath !== 'string') return false;
  return SENSITIVE_PATHS.some((pattern) => pattern.test(filePath));
}
function fingerprintCommand(
  command: string | NodeJS.ArrayBufferView<ArrayBufferLike>,
) {
  if (!command || typeof command !== 'string') return null;
  return crypto.createHash('sha256').update(command).digest('hex').slice(0, 12);
}
function summarizeCommand(command: string) {
  if (!command || typeof command !== 'string') {
    return {
      commandName: null,
      commandFingerprint: null,
    };
  }
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      commandName: null,
      commandFingerprint: null,
    };
  }
  if (trimmed.startsWith("'") || trimmed.startsWith('"')) {
    return {
      commandName: null,
      commandFingerprint: fingerprintCommand(trimmed),
    };
  }
  const firstToken = trimmed.split(/\s+/)[0] || '';
  const operation = firstToken.split('(', 1)[0]!.replace(/^['"]|['"]$/g, '');
  let commandName = null;
  if (
    /^\[(?:[A-Za-z_][\w]*\.)*[A-Za-z_][\w]*\]::[A-Za-z_][\w-]*$/.test(operation)
  ) {
    commandName = operation;
  } else if (/^[A-Za-z_][A-Za-z0-9_.:\\/-]*$/.test(operation)) {
    commandName = operation.split(/[\\/]/).pop() || null;
  }
  return {
    commandName,
    commandFingerprint: fingerprintCommand(trimmed),
  };
}
function emitGovernanceEvent(
  event:
    | {
        id: string;
        sessionId: any;
        eventType: string;
        payload: {
          sizeLimitBytes?: number;
          toolName?: any;
          hookPhase: any;
          secretTypes?: string[];
          location?: string;
          severity: string;
          filePath?: never;
          reason?: never;
        };
        resolvedAt: null;
        resolution: null;
      }
    | {
        id: string;
        sessionId: any;
        eventType: string;
        payload: {
          matchedPatterns: string[];
          severity: string;
          commandName: string | null;
          commandFingerprint: string | null;
          toolName: any;
          hookPhase: any;
          secretTypes?: never;
          location?: never;
          filePath?: never;
          reason?: never;
        };
        resolvedAt: null;
        resolution: null;
      }
    | {
        id: string;
        sessionId: any;
        eventType: string;
        payload: {
          sizeLimitBytes?: number;
          toolName?: any;
          hookPhase: any;
          filePath: any;
          reason: string;
          severity: string;
          secretTypes?: never;
          location?: never;
        };
        resolvedAt: null;
        resolution: null;
      }
    | {
        id: string;
        sessionId: any;
        eventType: string;
        payload: {
          reason: string;
          severity: string;
          commandName: string | null;
          commandFingerprint: string | null;
          toolName: any;
          hookPhase: any;
          secretTypes?: never;
          location?: never;
          filePath?: never;
        };
        resolvedAt: null;
        resolution: null;
      },
) {
  process.stderr.write(`[governance] ${JSON.stringify(event)}\n`);
}
function analyzeForGovernanceEvents(
  input: { tool_name: string; tool_input: {} },
  context: { sessionId?: any; hookPhase?: any } = {},
) {
  const events = [];
  const rawToolName = input.tool_name || '';
  const normalizedToolName = String(rawToolName).toLowerCase();
  const toolName = normalizedToolName === 'bash' ? 'Bash' : rawToolName;
  const toolInput: { command?: any; file_path?: any; path?: any } =
    input.tool_input || {};
  const toolOutput = getToolResultText(input);
  const sessionId = context.sessionId || null;
  const hookPhase = context.hookPhase || 'unknown';
  const inputText =
    typeof toolInput === 'object'
      ? JSON.stringify(toolInput)
      : String(toolInput);
  const inputSecrets = detectSecrets(inputText);
  const outputSecrets = detectSecrets(toolOutput);
  const allSecrets = [...inputSecrets, ...outputSecrets];
  if (allSecrets.length > 0) {
    events.push({
      id: generateEventId(),
      sessionId,
      eventType: 'secret_detected',
      payload: {
        toolName,
        hookPhase,
        secretTypes: allSecrets.map((s) => s.name),
        location: inputSecrets.length > 0 ? 'input' : 'output',
        severity: 'critical',
      },
      resolvedAt: null,
      resolution: null,
    });
  }
  if (toolName === 'Bash') {
    const command = toolInput.command || '';
    const matchedPatterns = detectApprovalRequired(command).map(
      (finding) => finding.pattern,
    );
    const commandSummary = summarizeCommand(command);
    if (matchedPatterns.length > 0) {
      events.push({
        id: generateEventId(),
        sessionId,
        eventType: 'approval_requested',
        payload: {
          toolName,
          hookPhase,
          ...commandSummary,
          matchedPatterns,
          severity: 'high',
        },
        resolvedAt: null,
        resolution: null,
      });
    }
  }
  const filePath = toolInput.file_path || toolInput.path || '';
  if (filePath && detectSensitivePath(filePath)) {
    events.push({
      id: generateEventId(),
      sessionId,
      eventType: 'policy_violation',
      payload: {
        toolName,
        hookPhase,
        filePath: filePath.slice(0, 200),
        reason: 'sensitive_file_access',
        severity: 'warning',
      },
      resolvedAt: null,
      resolution: null,
    });
  }
  if (SECURITY_RELEVANT_TOOLS.has(toolName) && hookPhase === 'post') {
    const command = toolInput.command || '';
    const hasElevated =
      /sudo\s/.test(command) ||
      /chmod\s/.test(command) ||
      /chown\s/.test(command);
    const commandSummary = summarizeCommand(command);
    if (hasElevated) {
      events.push({
        id: generateEventId(),
        sessionId,
        eventType: 'security_finding',
        payload: {
          toolName,
          hookPhase,
          ...commandSummary,
          reason: 'elevated_privilege_command',
          severity: 'medium',
        },
        resolvedAt: null,
        resolution: null,
      });
    }
  }
  return events;
}
function run(
  rawInput: string | undefined,
  options: {
    hookEventName?: string;
    maxStdin?: number;
    truncated?: boolean;
  } = {},
) {
  if (
    String(process.env.CLAUDE_GOVERNANCE_CAPTURE || '').toLowerCase() !== '1'
  ) {
    return rawInput;
  }
  let input = null;
  try {
    input = JSON.parse(rawInput!);
  } catch {
    input = null;
  }
  const sessionId = input?.session_id || process.env.CLAUDE_SESSION_ID || null;
  const hookPhase =
    getHookEventName(input, rawInput) || options.hookEventName || 'unknown';
  if (options.truncated) {
    emitGovernanceEvent({
      id: generateEventId(),
      sessionId,
      eventType: 'hook_input_truncated',
      payload: {
        hookPhase: hookPhase.startsWith('Pre') ? 'pre' : 'post',
        sizeLimitBytes: options.maxStdin || MAX_STDIN,
        severity: 'warning',
      },
      resolvedAt: null,
      resolution: null,
    });
  }
  if (!input) return rawInput;
  try {
    const events = analyzeForGovernanceEvents(input, {
      sessionId,
      hookPhase: hookPhase.startsWith('Pre') ? 'pre' : 'post',
    });
    if (events.length > 0) {
      for (const event of events) {
        emitGovernanceEvent(event);
      }
    }
  } catch {}
  return rawInput;
}
if (import.meta.main) {
  const { readStdinRaw, resolveMaxStdin } =
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts');
  const maxStdin = resolveMaxStdin(process.env.CLAUDE_HOOK_INPUT_MAX_BYTES);
  readStdinRaw(process.stdin, {
    maxStdin,
    truncated: /^(1|true|yes)$/i.test(
      String(process.env.CLAUDE_HOOK_INPUT_TRUNCATED || ''),
    ),
  })
    .then(({ raw, truncated }) => run(raw, { truncated, maxStdin }))
    .catch((error) =>
      process.stderr.write(
        '[Hook] governance capture failed: ' + error.message + '\n',
      ),
    );
}
export {
  APPROVAL_COMMANDS,
  SECRET_PATTERNS,
  SECURITY_RELEVANT_TOOLS,
  SENSITIVE_PATHS,
  analyzeForGovernanceEvents,
  detectApprovalRequired,
  detectSecrets,
  detectSensitivePath,
  generateEventId,
  run,
};
