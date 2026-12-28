import type { WithImplicitCoercion } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const MAX_STDIN = 1024 * 1024;
let raw = '';
const MODE_CONFIG: Record<string, any> = {
  audit: {
    fileName: 'bash-commands.log',
    format: (command: any) => `[${new Date().toISOString()}] ${command}`,
  },
};
function isJwtHeader(header: string) {
  if (header.startsWith('eyJ')) return true;
  try {
    const decoded = JSON.parse(
      Buffer.from(header, 'base64url').toString('utf8'),
    );
    return Boolean(
      decoded && typeof decoded === 'object' && typeof decoded.alg === 'string',
    );
  } catch {
    return false;
  }
}
function mayBeJwtHeader(seg: string, j: number) {
  const bytes = Buffer.from(seg.slice(j, j + 4), 'base64url');
  return (
    bytes.length >= 2 &&
    (bytes[1] === 0x22 ||
      bytes[1] === 0x20 ||
      bytes[1] === 0x09 ||
      bytes[1] === 0x0a ||
      bytes[1] === 0x0d)
  );
}
const MAX_HEADER_DECODES = 8;
function findJwtHeader(seg: string) {
  let decodes = 0;
  for (let j = 0; j + 10 <= seg.length; j++) {
    if (
      !(
        (j === 0 || seg[j - 1] === '-' || seg[j - 1] === '_') &&
        seg[j] === 'e' &&
        (seg[j + 1] === 'y' || seg[j + 1] === 'w')
      )
    )
      continue;
    if (seg.startsWith('eyJ', j)) return j;
    if (!mayBeJwtHeader(seg, j)) continue;
    if (decodes >= MAX_HEADER_DECODES) return j;
    decodes++;
    if (isJwtHeader(seg.slice(j))) return j;
  }
  return -1;
}
function redactJwtsInChain(chain: string) {
  if (!chain.includes('.')) return chain;
  const segs = chain.split('.');
  const out = [];
  let i = 0;
  while (i < segs.length) {
    const seg = segs[i];
    if (i + 2 < segs.length && segs[i + 1]!.length > 0) {
      const start = findJwtHeader(seg!);
      if (start >= 0) {
        out.push(`${seg!.slice(0, start)}<REDACTED>`);
        i += 3;
        continue;
      }
    }
    out.push(seg);
    i++;
  }
  return out.join('.');
}
const CREDENTIAL_WORD =
  /secret|token(?!iz)|api[_-]?key|authorization|credentials?|auth\b|auth[_-]?config/i;
function isTokenCount(name: string | undefined, value: string) {
  return (
    /^\d+$/.test(value) &&
    /max/i.test(name!) &&
    !/secret|api[_-]?key|token(?!s)/i.test(name!)
  );
}
const ASSIGNMENT_KEY = /(?<![\w.-])([\w.-]+)(?:\s*[:=]\s*|\s+)/g;
function isQuoteStart(text: { [x: string]: string }, i: number) {
  return (
    text[i] === '"' ||
    text[i] === "'" ||
    (text[i] === '$' && text[i + 1] === "'")
  );
}
function skipQuoted(text: string, start: number) {
  const ansi = text[start] === '$';
  const quote = ansi ? "'" : text[start];
  const escapes = ansi || quote === '"';
  let i = start + (ansi ? 2 : 1);
  while (i < text.length) {
    if (escapes && text[i] === '\\') i += 2;
    else if (text[i] === quote) return i + 1;
    else i++;
  }
  return text.length;
}
function wordEnd(text: string, start: number) {
  let i = start;
  const delimiters = [];
  while (i < text.length) {
    if (isQuoteStart(text as unknown as { [x: string]: string }, i))
      i = skipQuoted(text, i);
    else if (text[i] === '\\') i += 2;
    else if (text[i] === '(') {
      delimiters.push(')');
      i++;
    } else if (text[i] === '{' && text[i - 1] === '$') {
      delimiters.push('}');
      i++;
    } else if (
      delimiters.length > 0 &&
      text[i] === delimiters[delimiters.length - 1]
    ) {
      delimiters.pop();
      i++;
    } else if (
      delimiters.length === 0 &&
      (/\s/.test(text[i]!) || /[;|&]/.test(text[i]!))
    )
      break;
    else i++;
  }
  return Math.min(i, text.length);
}
function enclosedEnd(text: string, start: number, open: string) {
  const close = open === '"' ? '"' : "'";
  const escapes = open !== "'";
  if (text[start] === close) {
    const next = text[start + 1];
    return next === undefined || /\s/.test(next) ? start : wordEnd(text, start);
  }
  let i = start;
  while (i < text.length && text[i] !== close)
    i += escapes && text[i] === '\\' ? 2 : 1;
  if (i >= text.length) return text.length;
  const joined = wordEnd(text, i + 1);
  return joined > i + 1 ? joined : i;
}
function redactAssignments(text: string) {
  let out = '';
  let copied = 0;
  let scan = 0;
  let open = null;
  ASSIGNMENT_KEY.lastIndex = 0;
  let match;
  while ((match = ASSIGNMENT_KEY.exec(text))) {
    if (!CREDENTIAL_WORD.test(match[1]!)) continue;
    if (
      match[1]!.toLowerCase() === 'auth' &&
      !match[0].includes('=') &&
      !match[0].includes(':')
    )
      continue;
    if (
      !match[0].includes('=') &&
      !match[0].includes(':') &&
      !/password|token|authorization/i.test(match[1]!)
    )
      continue;
    const authScheme =
      match[1]!.toLowerCase() === 'authorization'
        ? /^\S+\s+/.exec(text.slice(match.index + match[0].length))
        : /^(?:bearer|basic|token|bot)(?:\s+|[-_](?=<REDACTED>))/i.exec(
            text.slice(match.index + match[0].length),
          );
    const valueStart =
      match.index + match[0].length + (authScheme ? authScheme[0].length : 0);
    while (scan < valueStart) {
      if (open === null) {
        if (isQuoteStart(text as unknown as { [x: string]: string }, scan)) {
          open = text[scan] === '$' ? "$'" : text[scan];
          scan += open!.length;
        } else scan += text[scan] === '\\' ? 2 : 1;
      } else if (open !== "'" && text[scan] === '\\') scan += 2;
      else {
        if (text[scan] === (open === '"' ? '"' : "'")) open = null;
        scan++;
      }
    }
    const end =
      open === null
        ? wordEnd(text, valueStart)
        : enclosedEnd(text, valueStart, open!);
    if (
      end > valueStart &&
      !isTokenCount(match[1], text.slice(valueStart, end))
    ) {
      const prefix =
        match[1]!.toLowerCase() === 'authorization'
          ? `${text.slice(copied, match.index)}Authorization:`
          : match[1]!.toLowerCase() === '--token'
            ? `${text.slice(copied, match.index)}--token=`
            : /password/i.test(match[1]!)
              ? `${text.slice(copied, match.index)}${match[1]!.replace(/password/i, 'password')}${match[0].slice(match[1]!.length)}`
              : text.slice(copied, valueStart);
      out += `${prefix}<REDACTED>`;
      copied = end;
      ASSIGNMENT_KEY.lastIndex = end;
    }
  }
  return out + text.slice(copied);
}
function sanitizeCommand(command: any) {
  const masked = String(command || '')
    .replace(/\n/g, ' ')
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
      '<REDACTED>',
    )
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, '<REDACTED>')
    .replace(/[A-Za-z0-9_.-]+/g, redactJwtsInChain);
  return redactAssignments(masked)
    .replace(/\bAKIA[A-Z0-9]{16}\b/g, '<REDACTED>')
    .replace(/\bASIA[A-Z0-9]{16}\b/g, '<REDACTED>')
    .replace(/password[= ][^ ]*/gi, 'password=<REDACTED>')
    .replace(/\bghp_[A-Za-z0-9_]+\b/g, '<REDACTED>')
    .replace(/\bgho_[A-Za-z0-9_]+\b/g, '<REDACTED>')
    .replace(/\bghs_[A-Za-z0-9_]+\b/g, '<REDACTED>')
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, '<REDACTED>');
}
const LOG_MAX_BYTES = 10 * 1024 * 1024;
const LOG_FILE_MODE = 0o600;
const LOG_LOCK_WAIT_MS = 500;
function sameLogLock(left: fs.BigIntStats, right: fs.BigIntStats) {
  return (
    left.ino === right.ino &&
    (left.dev === right.dev ||
      (process.platform === 'win32' && (!left.dev || !right.dev)))
  );
}
function restoreLogLock(quarantine: fs.PathLike, lockPath: fs.PathLike) {
  fs.linkSync(quarantine, lockPath);
  fs.unlinkSync(quarantine);
}
function reserveLogQuarantine(lockPath: any, phase: string) {
  const quarantine = `${lockPath}.${phase}-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  const descriptor = fs.openSync(quarantine, 'wx', LOG_FILE_MODE);
  fs.closeSync(descriptor);
  return quarantine;
}
function publishLogLock(lockPath: fs.PathLike) {
  const temporary = `${lockPath}.create-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  let descriptor: number | undefined = fs.openSync(
    temporary,
    'wx',
    LOG_FILE_MODE,
  );
  let identity;
  try {
    fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
    fs.fsyncSync(descriptor);
    identity = fs.fstatSync(descriptor, { bigint: true });
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.linkSync(temporary, lockPath);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    fs.rmSync(temporary, { force: true });
  }
  return () => {
    const quarantine = reserveLogQuarantine(lockPath, 'release');
    fs.renameSync(lockPath, quarantine);
    if (!sameLogLock(fs.lstatSync(quarantine, { bigint: true }), identity)) {
      restoreLogLock(quarantine, lockPath);
      throw new Error('Command log lock changed owner before release');
    }
    fs.unlinkSync(quarantine);
  };
}
function inspectLogLock(lockPath: fs.PathLike) {
  const descriptor = fs.openSync(
    lockPath,
    fs.constants.O_RDONLY |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0),
  );
  try {
    const identity = fs.fstatSync(descriptor, { bigint: true });
    const named = fs.lstatSync(lockPath, { bigint: true });
    if (
      !identity.isFile() ||
      named.isSymbolicLink() ||
      !sameLogLock(identity, named) ||
      identity.size > 4096n
    )
      return null;
    const bytes = Buffer.alloc(4097);
    const count = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
    if (count > 4096) return null;
    const owner = JSON.parse(bytes.subarray(0, count).toString('utf8'));
    if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) return null;
    try {
      process.kill(owner.pid, 0);
      return null;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
        ? identity
        : null;
    }
  } finally {
    fs.closeSync(descriptor);
  }
}
function recoverLogLock(lockPath: fs.PathLike) {
  let releaseGuard;
  try {
    releaseGuard = publishLogLock(`${lockPath}.recover`);
  } catch {
    return null;
  }
  try {
    const identity = inspectLogLock(lockPath);
    if (!identity) return null;
    const quarantine = reserveLogQuarantine(lockPath, 'stale');
    fs.renameSync(lockPath, quarantine);
    if (!sameLogLock(fs.lstatSync(quarantine, { bigint: true }), identity)) {
      restoreLogLock(quarantine, lockPath);
      return null;
    }
    fs.unlinkSync(quarantine);
    return publishLogLock(lockPath);
  } finally {
    releaseGuard();
  }
}
function acquireLogLock(filePath: any) {
  const lockPath = `${filePath}.lock`;
  const deadline = performance.now() + LOG_LOCK_WAIT_MS;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    try {
      return publishLogLock(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null;
    }
    try {
      const release = recoverLogLock(lockPath);
      if (release) return release;
    } catch {}
    const remaining = deadline - performance.now();
    if (remaining <= 0) return null;
    Atomics.wait(sleeper, 0, 0, Math.min(10, remaining));
  }
}
function appendOnly(
  filePath: fs.PathLike,
  data: string | NodeJS.ArrayBufferView<ArrayBufferLike>,
) {
  const descriptor = fs.openSync(filePath, 'a', LOG_FILE_MODE);
  try {
    if (process.platform !== 'win32') fs.fchmodSync(descriptor, LOG_FILE_MODE);
    fs.writeSync(descriptor!, data as string);
  } finally {
    fs.closeSync(descriptor);
  }
}
function appendLine(filePath: string, line: any) {
  const data = `${line}\n`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const release = acquireLogLock(filePath);
  if (!release) {
    appendOnly(filePath, data);
    return;
  }
  try {
    let stat = null;
    try {
      stat = fs.statSync(filePath);
    } catch {}
    if (
      stat &&
      stat.isFile() &&
      process.platform !== 'win32' &&
      (stat.mode & 0o077) !== 0
    ) {
      fs.chmodSync(filePath, LOG_FILE_MODE);
    }
    if (
      stat &&
      stat.isFile() &&
      stat.size > 0 &&
      stat.size + Buffer.byteLength(data) > LOG_MAX_BYTES
    ) {
      try {
        fs.renameSync(filePath, `${filePath}.1`);
      } catch {}
    }
    appendOnly(filePath, data);
  } finally {
    try {
      release();
    } catch {}
  }
}
function claudeConfigDir() {
  return (
    require('../../infrastructure/claude-home.ts') as typeof import('../../infrastructure/claude-home.ts')
  ).resolveClaudeHome();
}
function run(rawInput: string, mode = 'audit') {
  const config = MODE_CONFIG[mode];
  try {
    if (config) {
      const input = String(rawInput || '').trim()
        ? JSON.parse(String(rawInput))
        : {};
      const command = sanitizeCommand(input.tool_input?.command || '?');
      appendLine(
        path.join(claudeConfigDir(), config.fileName),
        config.format(command),
      );
    }
  } catch {}
  return typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput);
}
function main() {
  const mode = process.argv[2];
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (raw.length < MAX_STDIN) {
      const remaining = MAX_STDIN - raw.length;
      raw += chunk.substring(0, remaining);
    }
  });
  process.stdin.on('end', () => {
    process.stdout.write(run(raw, mode));
  });
}
if (import.meta.main) {
  main();
}
export { LOG_MAX_BYTES, run, sanitizeCommand };
