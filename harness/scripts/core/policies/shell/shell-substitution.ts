function readBacktickSubstitution(source: string, startIndex: number) {
  let body = '';
  let endIndex = startIndex + 1;
  while (endIndex < source.length) {
    const inner = source[endIndex];
    if (inner === '\\') {
      const escaped = source[endIndex + 1];
      body = escaped === undefined ? `${body}\\` : `${body}\\${escaped}`;
      endIndex += escaped === undefined ? 1 : 2;
      continue;
    }
    if (inner === '`') break;
    body = `${body}${inner}`;
    endIndex += 1;
  }
  return { body, endIndex };
}
function readDollarSubstitution(source: string, startIndex: number) {
  let body = '';
  let depth = 1;
  let inSingle = false;
  let inDouble = false;
  let endIndex = startIndex + 2;
  while (endIndex < source.length && depth > 0) {
    const inner = source[endIndex];
    if (inner === '\\' && !inSingle) {
      const escaped = source[endIndex + 1];
      body = escaped === undefined ? `${body}\\` : `${body}\\${escaped}`;
      endIndex += escaped === undefined ? 1 : 2;
      continue;
    }
    if (inner === "'" && !inDouble) inSingle = !inSingle;
    else if (inner === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && inner === '(') depth += 1;
    else if (!inSingle && !inDouble && inner === ')') depth -= 1;
    if (depth > 0) body = `${body}${inner}`;
    endIndex += depth > 0 ? 1 : 0;
  }
  return { body, endIndex };
}
function* iterateCommandSubstitutions(
  input: string,
  options: { literalOuterQuotes?: boolean } = {},
): Generator<string> {
  const source = String(input || '');
  const literalOuterQuotes = options.literalOuterQuotes === true;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\' && !inSingle) {
      i += 1;
      continue;
    }
    if (!literalOuterQuotes && ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (!literalOuterQuotes && ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle) continue;
    const span = ch === '`' ? readBacktickSubstitution(source, i) : null;
    const substitution =
      ch === '$' && source[i + 1] === '('
        ? readDollarSubstitution(source, i)
        : span;
    if (!substitution) continue;
    i = substitution.endIndex;
    if (!substitution.body.trim()) continue;
    yield substitution.body;
    yield* iterateCommandSubstitutions(substitution.body);
  }
}
function extractCommandSubstitutions(
  input: any,
  options: { literalOuterQuotes?: boolean } = {},
) {
  return [...iterateCommandSubstitutions(input, options)];
}
function parenDelta(ch: string) {
  if (ch === '(') return 1;
  if (ch === ')') return -1;
  return 0;
}
function opensAnsiC(source: string, i: number) {
  if (source[i - 1] !== '$') return false;
  let backslashes = 0;
  while (source[i - 2 - backslashes] === '\\') backslashes += 1;
  return backslashes % 2 === 0;
}
function escapesActive(quotes: {
  inSingle: any;
  inDouble?: boolean;
  ansiC?: boolean;
}) {
  return !quotes.inSingle || quotes.ansiC;
}
function toggleQuote(
  source: string,
  i: number,
  quotes: { inSingle: any; inDouble: any; ansiC?: boolean },
) {
  const ch = source[i];
  if (ch === "'" && !quotes.inDouble) {
    const inSingle = !quotes.inSingle;
    return { ...quotes, inSingle, ansiC: inSingle && opensAnsiC(source, i) };
  }
  if (ch === '"' && !quotes.inSingle) {
    return { ...quotes, inDouble: !quotes.inDouble };
  }
  return null;
}
function findParenSpanEnd(source: string, start: number) {
  let quotes: { inSingle: boolean; inDouble: boolean; ansiC?: boolean } = {
    inSingle: false,
    inDouble: false,
    ansiC: false,
  };
  let depth = 1;
  let i = start;
  while (i < source.length && depth > 0) {
    const inner = source[i];
    if (inner === '\\' && escapesActive(quotes)) {
      i += 2;
      continue;
    }
    const toggled = toggleQuote(source, i, quotes);
    if (toggled) {
      quotes = toggled;
    } else if (!quotes.inSingle && !quotes.inDouble) {
      depth += parenDelta(inner!);
    }
    i += 1;
  }
  return i;
}
function findBacktickEnd(source: string, start: number) {
  let i = start;
  while (i < source.length && source[i] !== '`') {
    if (source[i] === '\\' && i + 1 < source.length) {
      i += 2;
      continue;
    }
    i += 1;
  }
  return i;
}
function skipOuterSpan(
  source: string,
  i: number,
  quotes: { inSingle: any; inDouble: any; ansiC?: boolean },
) {
  const ch = source[i];
  if (
    ch === '\\' &&
    escapesActive(
      quotes as unknown as {
        inSingle: any;
        inDouble?: boolean;
        ansiC?: boolean;
      },
    )
  )
    return { skipped: i + 1, quotes };
  const toggled = toggleQuote(source, i, quotes);
  if (toggled) return { skipped: i, quotes: toggled };
  if (quotes.inSingle || quotes.inDouble) return { skipped: i, quotes };
  if (ch === '$' && source[i + 1] === '(')
    return { skipped: findParenSpanEnd(source, i + 2) - 1, quotes };
  if (ch === '`') return { skipped: findBacktickEnd(source, i + 1), quotes };
  return { skipped: -1, quotes };
}
function readSubshellBody(source: string, start: number) {
  let quotes: { inSingle: boolean; inDouble: boolean; ansiC?: boolean } = {
    inSingle: false,
    inDouble: false,
    ansiC: false,
  };
  let depth = 1;
  let body = '';
  let i = start;
  while (i < source.length && depth > 0) {
    const inner = source[i];
    if (inner === '\\' && escapesActive(quotes)) {
      body += source.slice(i, i + 2);
      i = Math.min(i + 2, source.length);
      continue;
    }
    const toggled = toggleQuote(source, i, quotes);
    if (toggled) {
      quotes = toggled;
    } else if (!quotes.inSingle && !quotes.inDouble) {
      depth += parenDelta(inner!);
      if (depth === 0) break;
    }
    body += inner;
    i += 1;
  }
  return { body, end: i };
}
function extractSubshellGroups(input: string): string[] {
  const source = String(input || '');
  const groups = [];
  let quotes: { inSingle: boolean; inDouble: boolean; ansiC?: boolean } = {
    inSingle: false,
    inDouble: false,
    ansiC: false,
  };
  for (let i = 0; i < source.length; i++) {
    const step = skipOuterSpan(source, i, quotes);
    quotes = step.quotes;
    if (step.skipped !== -1) {
      i = step.skipped;
      continue;
    }
    if (source[i] !== '(') continue;
    const { body, end } = readSubshellBody(source, i + 1);
    i = end;
    if (body.trim()) {
      groups.push(body);
      groups.push(...extractSubshellGroups(body));
    }
  }
  return groups;
}
function findNestedSpanEnd(source: string, i: number) {
  const ch = source[i];
  if (ch === '$' && source[i + 1] === '(')
    return findParenSpanEnd(source, i + 2);
  if (ch === '`')
    return Math.min(findBacktickEnd(source, i + 1) + 1, source.length);
  if (ch === '(') return findParenSpanEnd(source, i + 1);
  return -1;
}
function opensBraceGroup(source: string, i: number) {
  if (source[i] !== '{' || !/\s/.test(source[i + 1] || '')) return false;
  return i === 0 || /[\s;|&(]/.test(source[i - 1]!);
}
function readBraceBody(source: string, start: number) {
  let quotes: { inSingle: boolean; inDouble: boolean; ansiC?: boolean } = {
    inSingle: false,
    inDouble: false,
    ansiC: false,
  };
  let depth = 1;
  let body = '';
  let i = start;
  while (i < source.length && depth > 0) {
    const inner = source[i];
    const prev = source[i - 1];
    if (inner === '\\' && escapesActive(quotes)) {
      body += source.slice(i, i + 2);
      i = Math.min(i + 2, source.length);
      continue;
    }
    const toggled = toggleQuote(source, i, quotes);
    if (toggled) quotes = toggled;
    if (toggled || quotes.inSingle || quotes.inDouble) {
      body += inner;
      i += 1;
      continue;
    }
    const spanEnd = findNestedSpanEnd(source, i);
    if (spanEnd !== -1) {
      body += source.slice(i, spanEnd);
      i = spanEnd;
      continue;
    }
    if (inner === '{' && /\s/.test(source[i + 1] || '')) {
      if (/[\s;|&(]/.test(prev!)) depth += 1;
    } else if (inner === '}' && (prev === ';' || /\s/.test(prev!))) {
      depth -= 1;
      if (depth === 0) break;
    }
    body += inner;
    i += 1;
  }
  return { body, end: i };
}
function extractBraceGroups(input: string): string[] {
  const source = String(input || '');
  const groups = [];
  let quotes: { inSingle: boolean; inDouble: boolean; ansiC?: boolean } = {
    inSingle: false,
    inDouble: false,
    ansiC: false,
  };
  for (let i = 0; i < source.length; i++) {
    const step = skipOuterSpan(source, i, quotes);
    quotes = step.quotes;
    if (step.skipped !== -1) {
      i = step.skipped;
      continue;
    }
    if (source[i] === '(') {
      i = findParenSpanEnd(source, i + 1) - 1;
      continue;
    }
    if (!opensBraceGroup(source, i)) continue;
    const { body, end } = readBraceBody(source, i + 1);
    i = end;
    if (body.trim()) {
      groups.push(body);
      groups.push(...extractBraceGroups(body));
    }
  }
  return groups;
}
export {
  extractCommandSubstitutions,
  extractSubshellGroups,
  extractBraceGroups,
};
