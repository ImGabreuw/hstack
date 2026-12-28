const ANSI_C_QUOTED_RE = /\$'((?:\\[\s\S]|[^'\\])*)'/y;
const ANSI_C_ESCAPES: Record<string, any> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
};
const ANSI_C_TOKEN_RE =
  /\\(x[0-9A-Fa-f]{1,2}|[0-7]{1,3})|\\(u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|c[\s\S]|[\s\S])|[^\\]+|\\/g;
function ansiCEscape(code: string, escape: any) {
  if ('uU'.includes(code[0]!) && code.length > 1) {
    const value = parseInt(code.slice(1), 16);
    return value <= 0x10ffff ? String.fromCodePoint(value) : escape;
  }
  if (code[0] === 'c' && code.length > 1)
    return String.fromCharCode(code.charCodeAt(1) & 0x1f);
  return ANSI_C_ESCAPES[code] ?? (`\\'"?`.includes(code) ? code : escape);
}
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function decodeAnsiC(text: string | undefined) {
  const chunks = [];
  for (const [token, byte, code] of text!.matchAll(ANSI_C_TOKEN_RE)) {
    if (byte !== undefined) {
      chunks.push(
        Buffer.of(
          byte[0] === 'x'
            ? parseInt(byte.slice(1), 16)
            : parseInt(byte, 8) & 0xff,
        ),
      );
    } else {
      chunks.push(
        Buffer.from(
          code === undefined ? token : ansiCEscape(code, token),
          'utf8',
        ),
      );
    }
  }
  try {
    return UTF8.decode(Buffer.concat(chunks));
  } catch {
    return null;
  }
}
function readWord(command: string, start: number) {
  let word = '';
  let quote = null;
  let quoted = false;
  let utf8 = true;
  let i = start;
  for (; i < command.length; i++) {
    const ch = command[i];
    if (!quote && ch === '$' && command[i + 1] === '$') {
      word += '$$';
      i++;
      continue;
    }
    ANSI_C_QUOTED_RE.lastIndex = i;
    const ansiC = !quote && ch === '$' ? ANSI_C_QUOTED_RE.exec(command) : null;
    if (quote) {
      if (
        quote === '"' &&
        ch === '\\' &&
        i + 1 < command.length &&
        '$`"\\\n'.includes(command[i + 1]!)
      ) {
        const next = command[++i];
        if (next !== '\n') word += next;
      } else if (ch === quote) quote = null;
      else word += ch;
    } else if (ansiC) {
      const decoded = decodeAnsiC(ansiC[1]);
      if (decoded === null) utf8 = false;
      else word += decoded.split('\0', 1)[0];
      quoted = true;
      i += ansiC[0].length - 1;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      quoted = true;
    } else if (ch === '$' && command[i + 1] === '"') {
      continue;
    } else if (ch === '\\' && i + 1 < command.length) {
      const next = command[++i];
      if (next !== '\n') {
        word += next;
        quoted = true;
      }
    } else if (/[ \t\n|&;()<>]/.test(ch!)) {
      break;
    } else {
      word += ch;
    }
  }
  return quote ? null : { word: utf8 ? word : null, quoted, end: i };
}
function heredocAt(command: string, index: number) {
  if (command[index - 1] === '<' || command[index + 2] === '<') return null;
  let i = index + 2;
  const stripTabs = command[i] === '-';
  if (stripTabs) i++;
  while (command[i] === ' ' || command[i] === '\t') i++;
  const word = readWord(command, i);
  if (!word || (!word.word && !word.quoted)) return null;
  return {
    text: command.slice(index, word.end),
    delimiter: word.word,
    stripTabs,
    expands: !word.quoted,
  };
}
function endOfParens(command: string, index: number) {
  let depth = 0;
  let quote = null;
  for (let i = index; i < command.length; i++) {
    const ch = command[i];
    if (ch === '\\' && quote !== "'") i++;
    else if (quote) quote = ch === quote ? null : quote;
    else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i + 1;
  }
  return -1;
}
function endOfArithmetic(command: string, index: number) {
  const end = endOfParens(command, index);
  return end !== -1 && command[end - 2] === ')' ? end : -1;
}
function commandSubstitutions(body: string) {
  const commands = [];
  let i = 0;
  while (i < body.length) {
    const backquoted = body[i] === '`';
    if (body[i] === '\\') {
      i += 2;
    } else if (backquoted || (body[i] === '$' && body[i + 1] === '(')) {
      const end = backquoted
        ? body.indexOf('`', i + 1) + 1
        : endOfParens(body, i + 1);
      if (end <= 0) break;
      commands.push(body.slice(backquoted ? i + 1 : i + 2, end - 1));
      i = end;
    } else {
      i++;
    }
  }
  return commands;
}
function isEscaped(command: string, index: number) {
  let count = 0;
  for (let i = index - 1; i >= 0 && command[i] === '\\'; i--) count++;
  return count % 2 === 1;
}
function startsWord(command: string, index: number, current: string) {
  if (current === '') return true;
  let before = index - 1;
  while (
    before >= 1 &&
    command[before] === '\n' &&
    command[before - 1] === '\\' &&
    !isEscaped(command, before - 1)
  ) {
    before -= 2;
  }
  return (
    before < 0 ||
    (/[ \t\n;&|(]/.test(command[before]!) && !isEscaped(command, before))
  );
}
function literalSpanEnd(command: string, index: number, atWordStart: boolean) {
  if (command[index] === '#' && atWordStart) {
    const newline = command.indexOf('\n', index);
    return newline === -1 ? command.length : newline;
  }
  return command[index] === '(' && command[index + 1] === '('
    ? endOfArithmetic(command, index)
    : -1;
}
function endsInEscape(text: string) {
  let count = 0;
  while (count < text.length && text[text.length - 1 - count] === '\\') count++;
  return count % 2 === 1;
}
function readHeredocBodies(command: string, start: number, heredocs: any) {
  let end = start;
  const substitutions = [];
  for (const { delimiter, stripTabs, expands } of heredocs) {
    const bodyStart = end;
    let bodyEnd = command.length;
    while (end < command.length) {
      const lineStart = end;
      let line = '';
      for (;;) {
        const newline = command.indexOf('\n', end);
        const lineEnd = newline === -1 ? command.length : newline;
        const part = command.slice(end, lineEnd);
        end = lineEnd + 1;
        if (!expands || newline === -1 || !endsInEscape(part)) {
          line += part;
          break;
        }
        line += part.slice(0, -1);
      }
      if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) {
        bodyEnd = lineStart;
        break;
      }
    }
    if (expands)
      substitutions.push(
        ...commandSubstitutions(command.slice(bodyStart, bodyEnd)),
      );
  }
  return { end: Math.min(end, command.length), substitutions };
}
function endLine(
  command: any,
  index: number,
  current: string,
  heredocs: {
    text: any;
    delimiter: string | null;
    stripTabs: boolean;
    expands: boolean;
  }[],
  segments: string[],
) {
  if (current.trim()) segments.push(current.trim());
  const { end, substitutions } = readHeredocBodies(
    command,
    index + 1,
    heredocs,
  );
  for (const substitution of substitutions)
    segments.push(...splitShellSegments(substitution));
  return end;
}
function splitShellSegments(command: string) {
  const segments = [];
  let current = '';
  let quote = null;
  let heredocs = [];
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (
        ch === '\\' &&
        i + 1 < command.length &&
        (quote === "$'" ||
          (quote === '"' && '$`"\\\n'.includes(command[i + 1]!)))
      ) {
        current += ch + command[i + 1];
        i++;
        continue;
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      current += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      current += ch + command[i + 1];
      i++;
      continue;
    }
    if (ch === '$' && command[i + 1] === '$') {
      current += '$$';
      i++;
      continue;
    }
    if (ch === '$' && command[i + 1] === "'") {
      quote = "$'";
      current += "$'";
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    const next = command[i + 1] || '';
    const prev = i > 0 ? command[i - 1] : '';
    const spanEnd = literalSpanEnd(
      command,
      i,
      ch === '#' && startsWord(command, i, current),
    );
    if (spanEnd !== -1) {
      current += command.slice(i, spanEnd);
      i = spanEnd - 1;
      continue;
    }
    const heredoc = ch === '<' && next === '<' ? heredocAt(command, i) : null;
    if (heredoc) {
      heredocs.push(heredoc);
      current += heredoc.text;
      i += heredoc.text.length - 1;
      continue;
    }
    if (ch === '\n') {
      i = endLine(command, i, current, heredocs, segments) - 1;
      heredocs = [];
      current = '';
      continue;
    }
    if (ch === '&' && next === '&') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === '|' && next === '|') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === ';') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    if (ch === '&' && next !== '&') {
      if (next === '>' || prev === '>') {
        current += ch;
        continue;
      }
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}
export { splitShellSegments };
