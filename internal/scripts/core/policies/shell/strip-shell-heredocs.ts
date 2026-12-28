import { extractCommandSubstitutions } from './shell-substitution.ts';
function isProvenPassiveHeredocLine(line: string | undefined) {
  const trimmed = line!.trim();
  if (/[;&|()`]/.test(trimmed)) return false;
  return /^(?:(?:command|builtin|env)\s+)?(?:(?:\.\/|\/(?:[\w.+-]+\/)*)?(?:cat|tee))(?=\s|[<>])/.test(
    trimmed,
  );
}
function parseHeredocDelimiter(line: string, operatorIndex: number) {
  let endIndex = operatorIndex + 2;
  const stripTabs = line[endIndex] === '-';
  if (stripTabs) endIndex += 1;
  while (endIndex < line.length && /[ \t]/.test(line[endIndex]!)) endIndex += 1;
  let delimiter = '';
  let quoted = false;
  const delimiterQuote =
    line[endIndex] === '"' || line[endIndex] === "'" ? line[endIndex] : null;
  if (delimiterQuote) {
    quoted = true;
    const closingQuote = line.indexOf(delimiterQuote, endIndex + 1);
    if (closingQuote < 0) return null;
    delimiter = line.slice(endIndex + 1, closingQuote);
    endIndex = closingQuote;
  } else {
    const match = line.slice(endIndex).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (!match) return null;
    delimiter = match[0];
    endIndex += delimiter.length - 1;
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(delimiter)) return null;
  const next = line[endIndex + 1];
  if (next && !/[\s;&|<>()]/.test(next)) return null;
  return { heredoc: { delimiter, quoted, stripTabs }, endIndex };
}
function* iterateHeredocs(line: string) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (
      (ch === '$' && line[i + 1] === '(' && line[i + 2] === '(') ||
      (ch === '(' && line[i + 1] === '(')
    ) {
      yield null;
      return;
    }
    if (ch === '$' && line[i + 1] === '[') {
      yield null;
      return;
    }
    if (ch === '#' && (i === 0 || /[\s;&|()]/.test(line[i - 1]!))) break;
    if (ch !== '<' || line[i + 1] !== '<') continue;
    if (line[i + 2] === '<') {
      yield null;
      return;
    }
    const prefix = line.slice(0, i);
    if (prefix.includes('((') || prefix.includes('[[')) {
      yield null;
      return;
    }
    const parsed = parseHeredocDelimiter(line, i);
    if (!parsed) {
      yield null;
      return;
    }
    yield parsed.heredoc;
    i = parsed.endIndex;
  }
  if (quote || escaped) yield null;
}
function findHeredocs(line: string | undefined) {
  const heredocs = [...iterateHeredocs(line!)];
  return heredocs.includes(null) ? null : heredocs;
}
function hasLineContinuation(line: string) {
  const trailing = line.match(/\\+$/);
  return Boolean(trailing && trailing[0].length % 2 === 1);
}
function normalizeUnquotedHeredocLines(lines: any[], stripTabs = false) {
  const logical = lines
    .map((line: string, index: number) => {
      const normalized = stripTabs ? line.replace(/^\t+/, '') : line;
      if (index === lines.length - 1) return normalized;
      return hasLineContinuation(normalized)
        ? normalized.slice(0, -1)
        : `${normalized}\n`;
    })
    .join('');
  return logical;
}
function readHeredocLine(
  lines: string[],
  startIndex: number,
  quoted: any,
  stripTabs: boolean | undefined,
) {
  if (quoted) {
    const text = stripTabs
      ? lines[startIndex]!.replace(/^\t+/, '')
      : lines[startIndex];
    return { text, nextIndex: startIndex + 1 };
  }
  let endIndex = startIndex;
  while (endIndex < lines.length - 1 && hasLineContinuation(lines[endIndex]!))
    endIndex += 1;
  const text = normalizeUnquotedHeredocLines(
    lines.slice(startIndex, endIndex + 1),
    stripTabs,
  );
  return { text, nextIndex: endIndex + 1 };
}
function extractHeredocCommandSubstitutions(
  body: any,
  stripTabs: boolean | undefined,
) {
  const text = normalizeUnquotedHeredocLines(body, stripTabs);
  return [
    ...new Set(extractCommandSubstitutions(text, { literalOuterQuotes: true })),
  ];
}
function consumeHeredocBody(
  lines: string[],
  startIndex: number,
  heredoc: { quoted: any; stripTabs: any; delimiter: any },
) {
  let lineIndex = startIndex;
  while (lineIndex < lines.length) {
    const logical = readHeredocLine(
      lines,
      lineIndex,
      heredoc.quoted,
      heredoc.stripTabs,
    );
    if (logical.text !== heredoc.delimiter) {
      lineIndex = logical.nextIndex;
      continue;
    }
    const body = lines.slice(startIndex, lineIndex);
    const substitutions = heredoc.quoted
      ? []
      : extractHeredocCommandSubstitutions(body, heredoc.stripTabs);
    return { nextIndex: logical.nextIndex, substitutions };
  }
  return null;
}
function consumeHeredocBodies(
  lines: string[],
  startIndex: number,
  heredocs: any[],
) {
  let state = { nextIndex: startIndex, chunks: null };
  for (const heredoc of heredocs) {
    const consumed = consumeHeredocBody(lines, state.nextIndex, heredoc);
    if (!consumed) return null;
    state = {
      nextIndex: consumed.nextIndex,
      chunks:
        consumed.substitutions.length === 0
          ? state.chunks
          : { substitutions: consumed.substitutions, previous: state.chunks },
    } as unknown as { nextIndex: number; chunks: null };
  }
  return state;
}
function* iterateSubstitutionChunks(chunks: null) {
  let ordered = null;
  for (let chunk: any = chunks; chunk; chunk = chunk.previous) {
    ordered = {
      substitutions: (chunk as Record<string, any>).substitutions,
      next: ordered,
    };
  }
  for (let chunk = ordered; chunk; chunk = chunk.next) {
    yield* chunk.substitutions;
  }
}
function stripHeredocBodies(input: string) {
  const raw = String(input || '');
  const lines = raw.split(/\r?\n/);
  let headerIndex = -1;
  let pending: ({
    delimiter: string;
    quoted: boolean;
    stripTabs: boolean;
  } | null)[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const heredocs = findHeredocs(line);
    if (heredocs === null) return raw;
    if (heredocs.length > 0 && !isProvenPassiveHeredocLine(line)) return raw;
    if (heredocs.length > 0) {
      pending = heredocs;
      headerIndex = lineIndex;
      break;
    }
  }
  if (headerIndex < 0) return lines.join('\n');
  const consumed = consumeHeredocBodies(lines, headerIndex + 1, pending);
  if (!consumed) return raw;
  const trailing = lines.slice(consumed.nextIndex);
  if (trailing.some((line) => line.trim())) return raw;
  const substitutions = iterateSubstitutionChunks(consumed.chunks);
  return [
    ...lines.slice(0, headerIndex + 1),
    ...substitutions,
    ...trailing,
  ].join('\n');
}
export { stripHeredocBodies };
