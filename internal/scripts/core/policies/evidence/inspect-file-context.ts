import type { LexerSpec } from './tokenize-source-code.ts';
interface InspectionSpec extends LexerSpec {
  flavor?: string;
  startsFresh?: (text: string, options?: any) => boolean;
}
interface InspectionState {
  text: string;
  i: number;
  lineEnd: string;
  continued: boolean;
  pending: any[];
  [key: string]: any;
}
import {
  isSpace,
  isIdentChar,
  isLetter,
  rustCharEnd,
  isBlank,
  hashStartsComment,
  hasLoneCarriageReturn,
  PS_SMART_QUOTES,
  psHashStartsComment,
  isTrivialEdit,
} from './tokenize-source-code.ts';
const REPLACEMENT_PATTERN = /\$[$&'`<0-9]/;
const MAX_FILE_CHARS = 1024 * 1024;
const MAX_WINDOW_CHARS = 128 * 1024;
const MAX_CONTEXT_WORK = 8 * 1024 * 1024;
const JS_REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);
const JS_CONTROL_HEADERS = new Set(['if', 'while', 'for', 'with']);
const CPP_RAW_PREFIXES = new Set(['R', 'u8R', 'uR', 'UR', 'LR']);
function isNewline(ch: string | undefined) {
  return ch === '\n' || ch === '\r';
}
function lineEndAt(text: string, i: number) {
  let j = i;
  while (j < text.length && !isNewline(text[j]!)) j++;
  return j;
}
function quotedEnd(text: string, i: number, quote: string, multiline: boolean) {
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') {
      j++;
      if (text[j] === '\r' && text[j + 1] === '\n') j++;
    } else if (ch === quote) {
      return j + 1;
    } else if (isNewline(ch!) && !multiline) {
      return -1;
    }
  }
  return -1;
}
function regexEnd(text: string, i: number) {
  let inClass = false;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (isNewline(ch!)) return -1;
    if (ch === '\\') {
      if (j + 1 >= text.length || isNewline(text[j + 1]!)) return -1;
      j++;
    } else if (inClass) {
      if (ch === ']') inClass = false;
    } else if (ch === '[') {
      inClass = true;
    } else if (ch === '/') {
      let k = j + 1;
      while (isIdentChar(text[k])) k++;
      return k;
    }
  }
  return -1;
}
function nestedBlockEnd(text: string, i: any) {
  let depth = 0;
  for (let j = i; j + 1 < text.length; j++) {
    if (text[j] === '/' && text[j + 1] === '*') {
      depth++;
      j++;
    } else if (text[j] === '*' && text[j + 1] === '/') {
      depth--;
      j++;
      if (depth === 0) return j + 1;
    }
  }
  return -1;
}
function textBlockEnd(text: string, i: number, escapes: boolean) {
  for (let j = i + 3; j < text.length; j++) {
    if (escapes && text[j] === '\\') {
      j++;
    } else if (!escapes && text[j] === '$' && text[j + 1] === '{') {
      return -1;
    } else if (text.startsWith('"""', j)) {
      let end = j + 3;
      while (text[end] === '"') end++;
      return end;
    }
  }
  return -1;
}
function kotlinStringEnd(text: string, i: number) {
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') j++;
    else if (ch === '$' && text[j + 1] === '{') return -1;
    else if (ch === '"') return j + 1;
    else if (isNewline(ch!)) return -1;
  }
  return -1;
}
function csharpStringEnd(text: string, i: any) {
  let j = i;
  let verbatim = false;
  let interpolated = false;
  while (text[j] === '@' || text[j] === '$') {
    if (text[j] === '@') verbatim = true;
    else interpolated = true;
    j++;
  }
  if (text.startsWith('"""', j)) return -1;
  for (let k = j + 1; k < text.length; k++) {
    const ch = text[k];
    if (ch === '"') {
      if (verbatim && text[k + 1] === '"') {
        k++;
        continue;
      }
      return k + 1;
    }
    if (!verbatim && ch === '\\') {
      k++;
    } else if (!verbatim && isNewline(ch!)) {
      return -1;
    } else if (interpolated && ch === '{') {
      if (text[k + 1] === '{') {
        k++;
        continue;
      }
      let m = k + 1;
      while (m < text.length && text[m] !== '}') {
        if ('"\'{/\n\r'.includes(text[m]!)) return -1;
        m++;
      }
      if (m >= text.length) return -1;
      k = m;
    }
  }
  return -1;
}
function cppRawEnd(text: string, quote: number) {
  const open = text.indexOf('(', quote + 1);
  if (open === -1 || open - quote - 1 > 16) return -1;
  const delimiter = text.slice(quote + 1, open);
  for (const ch of delimiter) {
    if (isSpace(ch) || isNewline(ch) || '()\\"'.includes(ch)) return -1;
  }
  const end = text.indexOf(`)${delimiter}"`, open + 1);
  return end === -1 ? -1 : end + delimiter.length + 2;
}
function rustRawEnd(text: string, i: number) {
  let j = i + (text[i] === 'r' ? 1 : 2);
  let hashes = '';
  while (text[j] === '#') {
    hashes += '#';
    j++;
  }
  if (text[j] !== '"') return null;
  const end = text.indexOf(`"${hashes}`, j + 1);
  return end === -1 ? -1 : end + 1 + hashes.length;
}
function wordStart(text: string, i: number) {
  let start = i;
  while (start > 0 && isIdentChar(text[start - 1])) start--;
  return start;
}
function cFamilyBacktickEnd(text: string, i: number, flavor: string) {
  if (flavor === 'kotlin') return quotedEnd(text, i, '`', false);
  if (flavor !== 'go') return -1;
  const end = text.indexOf('`', i + 1);
  return end === -1 ? -1 : end + 1;
}
function cFamilySingleQuoteEnd(text: string, i: number, flavor: string) {
  if (flavor === 'rust') {
    const end = rustCharEnd(text, i);
    return end === -1 ? null : end + 1;
  }
  if (flavor === 'c' && isIdentChar(text[i - 1]) && isIdentChar(text[i + 1])) {
    const first = text[wordStart(text, i)];
    if (first! >= '0' && first! <= '9') return null;
  }
  return quotedEnd(text, i, "'", false);
}
function cFamilyStringEnd(text: string, i: number, spec: InspectionSpec) {
  const ch = text[i];
  const flavor = spec.flavor;
  if (ch === '`') return cFamilyBacktickEnd(text, i, flavor!);
  if (ch === "'") return cFamilySingleQuoteEnd(text, i, flavor!);
  if (flavor === 'c') {
    const start = wordStart(text, i);
    const prefix = text.slice(start, i);
    if (CPP_RAW_PREFIXES.has(prefix)) return cppRawEnd(text, i);
    if (prefix.endsWith('R')) return -1;
  }
  if (flavor === 'java' && text.startsWith('"""', i))
    return textBlockEnd(text, i, true);
  if (flavor === 'kotlin')
    return text.startsWith('"""', i)
      ? textBlockEnd(text, i, false)
      : kotlinStringEnd(text, i);
  if (flavor === 'csharp' && text.startsWith('"""', i)) return -1;
  return quotedEnd(text, i, '"', flavor === 'rust');
}
function createCFamilyScan(text: string, spec: InspectionSpec) {
  const js = spec.flavor === 'js';
  return {
    text,
    spec,
    js,
    frames: [{ template: false, depth: 0 }],
    parens: [],
    lastWord: '',
    lastSig: 'op',
    lineEnd: '',
    continued: false,
    i: js && text.startsWith('#!') ? lineEndAt(text, 0) : 0,
  };
}
function stepTemplate(s: InspectionState) {
  const { text, frames } = s;
  const ch = text[s.i];
  if (ch === '\\') {
    s.i += 2;
  } else if (ch === '`') {
    frames.pop();
    s.lastSig = 'value';
    s.i++;
  } else if (ch === '$' && text[s.i + 1] === '{') {
    frames.push({ template: false, depth: 0 });
    s.lastSig = 'op';
    s.i += 2;
  } else {
    s.i++;
  }
}
function stepComment(s: InspectionState) {
  const { text, spec } = s;
  if (text[s.i] !== '/') return null;
  const next = text[s.i + 1];
  if (next === '/') {
    const end = lineEndAt(text, s.i);
    if (text.slice(s.i, end).trimEnd().endsWith('\\')) return false;
    s.i = end;
    return true;
  }
  if (next === '*') {
    const end = spec.rustDocs
      ? nestedBlockEnd(text, s.i)
      : text.indexOf('*/', s.i + 2);
    if (end === -1) return false;
    s.i = spec.rustDocs ? end : end + 2;
    s.lineEnd = '';
    return true;
  }
  return null;
}
function stepJsSlash(s: InspectionState) {
  const { text } = s;
  if (s.lastSig === 'op') {
    const end = regexEnd(text, s.i);
    if (end === -1) return false;
    s.lineEnd = text[end - 1]!;
    s.lastSig = 'value';
    s.i = end;
    return true;
  }
  if (
    s.lastSig === 'close' &&
    /[/'"`]/.test(text.slice(s.i + 1, lineEndAt(text, s.i)))
  )
    return false;
  s.lastSig = 'op';
  s.i++;
  return true;
}
function stepJs(s: InspectionState) {
  if (!s.js) return null;
  const { text, spec, frames } = s;
  const ch = text[s.i];
  const next = text[s.i + 1];
  if (ch === '`') {
    frames.push({ template: true, depth: 0 });
    s.i++;
    return true;
  }
  if (ch === '/') return stepJsSlash(s);
  if (
    ch === '<' &&
    (next === '!' ||
      (spec.jsx && (isLetter(next) || next === '/' || next === '>')))
  )
    return false;
  if (ch === '-' && next === '-' && text[s.i + 2] === '>') return false;
  const frame = frames[frames.length - 1];
  if (frames.length > 1 && ch === '{') frame.depth++;
  if (frames.length > 1 && ch === '}') {
    if (frame.depth === 0) {
      frames.pop();
      s.i++;
      return true;
    }
    frame.depth--;
  }
  return null;
}
function stepCSharpString(s: InspectionState) {
  const { text, spec } = s;
  const ch = text[s.i];
  if (spec.flavor !== 'csharp' || (ch !== '@' && ch !== '$')) return null;
  if (!/^[@$]{1,3}"/.test(text.slice(s.i, s.i + 4))) return null;
  const end = csharpStringEnd(text, s.i);
  if (end === -1) return false;
  s.lineEnd = '"';
  s.i = end;
  return true;
}
function stepRustRaw(s: InspectionState) {
  const { text, spec } = s;
  const ch = text[s.i];
  const next = text[s.i + 1];
  if (spec.flavor !== 'rust' || isIdentChar(text[s.i - 1])) return null;
  if (ch !== 'r' && !((ch === 'b' || ch === 'c') && next === 'r')) return null;
  const end = rustRawEnd(text, s.i);
  if (end === -1) return false;
  if (end === null) return null;
  s.lineEnd = text[end - 1]!;
  s.lastSig = 'value';
  s.i = end;
  return true;
}
function stepString(s: InspectionState) {
  const { text, spec } = s;
  const ch = text[s.i];
  if (ch !== '"' && ch !== "'" && ch !== '`') return null;
  const end = cFamilyStringEnd(text, s.i, spec);
  if (end === -1) return false;
  if (end === null) {
    s.i++;
    return true;
  }
  s.lineEnd = text[end - 1]!;
  s.lastSig = 'value';
  s.i = end;
  return true;
}
function stepWord(s: InspectionState) {
  const { text, js } = s;
  if (!isIdentChar(text[s.i])) return null;
  let end = s.i;
  while (end < text.length && isIdentChar(text[end])) end++;
  s.lastWord = text.slice(s.i, end);
  s.lastSig = js && JS_REGEX_KEYWORDS.has(s.lastWord) ? 'op' : 'value';
  s.lineEnd = text[end - 1]!;
  s.i = end;
  return true;
}
function stepPunctuation(s: InspectionState) {
  const ch = s.text[s.i];
  if (ch === '(') {
    s.parens.push(s.lastSig === 'value' && JS_CONTROL_HEADERS.has(s.lastWord));
    s.lastSig = 'op';
  } else if (ch === ')') {
    s.lastSig = s.parens.pop() ? 'op' : 'value';
  } else {
    s.lastSig = ch === '}' ? 'close' : ch === ']' ? 'value' : 'op';
  }
  s.lastWord = '';
  s.i++;
}
const C_FAMILY_TOKEN_STEPS = [
  stepJs,
  stepCSharpString,
  stepRustRaw,
  stepString,
  stepWord,
];
function stepToken(s: InspectionState) {
  for (const step of C_FAMILY_TOKEN_STEPS) {
    const result = step(s);
    if (result !== null) return result;
  }
  return null;
}
function cFamilyStartsFresh(text: string, spec: InspectionSpec) {
  const s = createCFamilyScan(text, spec);
  while (s.i < text.length) {
    const ch = text[s.i];
    if (s.frames[s.frames.length - 1]!.template) {
      stepTemplate(s as unknown as InspectionState);
      continue;
    }
    if (isNewline(ch!)) {
      s.continued = s.lineEnd === '\\';
      s.lineEnd = '';
      s.i++;
      continue;
    }
    if (isSpace(ch!)) {
      s.i++;
      continue;
    }
    const comment = stepComment(s as unknown as InspectionState);
    if (comment !== null) {
      if (!comment) return false;
      continue;
    }
    s.lineEnd = ch!;
    const token = stepToken(s as unknown as InspectionState);
    if (token === false) return false;
    if (token === null) stepPunctuation(s as unknown as InspectionState);
  }
  return s.frames.length === 1 && !s.continued;
}
function pythonFieldStep(
  text: string,
  j: number,
  quote: any,
  field: { depth: any },
) {
  const ch = text[j];
  if (ch === '{') {
    field.depth++;
  } else if (ch === '}') {
    field.depth--;
  } else if ((ch === '"' || ch === "'") && ch !== quote) {
    let k = j + 1;
    while (k < text.length && text[k] !== ch) {
      if (text[k] === quote || text[k] === '\\' || isNewline(text[k]!))
        return -1;
      k++;
    }
    if (k >= text.length) return -1;
    return k;
  } else if (ch === quote || ch === '#' || ch === '\\' || isNewline(ch!)) {
    return -1;
  }
  return j;
}
function pythonStringEnd(text: string, i: number, prefix: string) {
  const quote = text[i];
  const triple = text[i + 1] === quote && text[i + 2] === quote;
  const quoteLength = triple ? 3 : 1;
  const fString = prefix.toLowerCase().includes('f');
  const field = { depth: 0 };
  for (let j = i + quoteLength; j < text.length; j++) {
    const ch = text[j];
    if (fString && field.depth > 0) {
      j = pythonFieldStep(text, j, quote, field);
      if (j === -1) return -1;
      continue;
    }
    if (ch === '\\') {
      j++;
      if (text[j] === '\r' && text[j + 1] === '\n') j++;
    } else if (fString && ch === '{') {
      if (text[j + 1] === '{') j++;
      else field.depth = 1;
    } else if (isNewline(ch!) && !triple) {
      return -1;
    } else if (
      ch === quote &&
      (!triple || (text[j + 1] === quote && text[j + 2] === quote))
    ) {
      return j + quoteLength;
    }
  }
  return -1;
}
function pythonStartsFresh(text: string) {
  let lineEnd = '';
  let continued = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (isNewline(ch!)) {
      continued = lineEnd === '\\';
      lineEnd = '';
      i++;
    } else if (isSpace(ch!)) {
      i++;
    } else if (ch === '#') {
      i = lineEndAt(text, i);
    } else if (ch === '"' || ch === "'") {
      const start = wordStart(text, i);
      const prefix = text.slice(start, i);
      if (prefix.length > 2 || /[^rbuf]/i.test(prefix)) return false;
      const end = pythonStringEnd(text, i, prefix);
      if (end === -1) return false;
      lineEnd = ch!;
      i = end;
    } else {
      lineEnd = ch!;
      i++;
    }
  }
  return !continued;
}
function heredocDelimiter(text: string, i: number) {
  let j = i + 2;
  const stripTabs = text[j] === '-';
  if (stripTabs) j++;
  while (isBlank(text[j]!)) j++;
  let word = '';
  while (
    j < text.length &&
    !isBlank(text[j]!) &&
    !isNewline(text[j]!) &&
    !';|&<>()'.includes(text[j]!)
  ) {
    if (!'\'"\\'.includes(text[j]!)) word += text[j];
    j++;
  }
  return word ? { word, stripTabs, end: j } : null;
}
function skipHeredocs(text: string, i: any, pending: any) {
  let at = i;
  for (const doc of pending) {
    for (;;) {
      if (at >= text.length) return -1;
      const end = lineEndAt(text, at);
      let line = text.slice(at, end);
      if (doc.stripTabs) line = line.replace(/^\t+/, '');
      at = end + (text[end] === '\r' && text[end + 1] === '\n' ? 2 : 1);
      if (line === doc.word) break;
    }
  }
  return at;
}
const MAX_NESTING = 8;
function shSingleQuoteEnd(text: string, i: number) {
  if (text[i - 1] === '$') return quotedEnd(text, i, "'", true);
  return text.indexOf("'", i + 1) + 1 || -1;
}
function shSubstitutionEnd(text: string, i: number, level: number) {
  if (level > MAX_NESTING) return -1;
  let depth = 0;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') {
      j++;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return j + 1;
    } else if (ch === "'" || ch === '"') {
      const end =
        ch === "'"
          ? shSingleQuoteEnd(text, j)
          : shDoubleQuoteScan(text, j, level + 1);
      if (end === -1) return -1;
      j = end - 1;
    } else if (
      ch === '`' ||
      (ch === '<' && text[j + 1] === '<') ||
      (ch === '#' && hashStartsComment(text, j) !== false)
    ) {
      return -1;
    } else if (
      ch === 'c' &&
      text.startsWith('case', j) &&
      !isIdentChar(text[j - 1]) &&
      !isIdentChar(text[j + 4])
    ) {
      return -1;
    }
  }
  return -1;
}
function shDoubleQuoteScan(text: string, i: number, level: number) {
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '"') return j + 1;
    if (ch === '\\') {
      j++;
    } else if (ch === '`') {
      return -1;
    } else if (ch === '$' && text[j + 1] === '(') {
      const end = shSubstitutionEnd(text, j, level);
      if (end === -1) return -1;
      j = end - 1;
    } else if (ch === '$' && text[j + 1] === '{') {
      const close = text.indexOf('}', j + 2);
      if (close === -1 || /["'\n\r]/.test(text.slice(j + 2, close))) return -1;
      j = close;
    }
  }
  return -1;
}
function advanceTo(s: InspectionState, end: number) {
  if (end === -1) return false;
  s.i = end;
  return true;
}
function shNewline(s: InspectionState) {
  const { text } = s;
  s.continued = s.lineEnd === '\\';
  s.lineEnd = '';
  s.i += text[s.i] === '\r' && text[s.i + 1] === '\n' ? 2 : 1;
  if (s.pending.length > 0) {
    s.i = skipHeredocs(text, s.i, s.pending);
    if (s.i === -1) return false;
    s.pending.length = 0;
  }
  return true;
}
function shQuotedToken(s: InspectionState) {
  const { text } = s;
  const ch = text[s.i];
  if (ch === "'") return advanceTo(s, shSingleQuoteEnd(text, s.i));
  if (ch === '"') return advanceTo(s, shDoubleQuoteScan(text, s.i, 0));
  const end = text.indexOf('`', s.i + 1);
  if (end === -1 || /['"\\#\n\r]/.test(text.slice(s.i + 1, end))) return false;
  s.i = end + 1;
  return true;
}
function shHashToken(s: InspectionState) {
  const { text } = s;
  const starts = hashStartsComment(text, s.i);
  if (starts === null) return false;
  s.i = starts ? lineEndAt(text, s.i) : s.i + 1;
  if (starts) s.lineEnd = '';
  return true;
}
function shHeredocToken(s: InspectionState) {
  const { text } = s;
  if (text[s.i + 2] === '<') {
    s.i += 3;
    return true;
  }
  const doc = heredocDelimiter(text, s.i);
  if (!doc) return false;
  s.pending.push(doc);
  s.i = doc.end;
  return true;
}
function shStartsFresh(text: string) {
  if (hasLoneCarriageReturn(text)) return false;
  const s = { text, pending: [], lineEnd: '', continued: false, i: 0 };
  while (s.i < text.length) {
    const ch = text[s.i];
    if (isNewline(ch!)) {
      if (!shNewline(s)) return false;
      continue;
    }
    if (isBlank(ch!)) {
      s.i++;
      continue;
    }
    s.lineEnd = ch!;
    let ok = true;
    if (ch === '\\') {
      s.i += isNewline(text[s.i + 1]!) ? 1 : 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      ok = shQuotedToken(s);
    } else if (ch === '#') {
      ok = shHashToken(s);
    } else if (ch === '<' && text[s.i + 1] === '<') {
      ok = shHeredocToken(s);
    } else {
      s.i++;
    }
    if (!ok) return false;
  }
  return !s.continued && s.pending.length === 0;
}
function psSingleQuoteEnd(text: string, i: number) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] !== "'") continue;
    if (text[j + 1] !== "'") return j + 1;
    j++;
  }
  return -1;
}
function psSubexpressionEnd(text: string, i: number, level: number) {
  if (level > MAX_NESTING) return -1;
  let depth = 0;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '`') {
      j++;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return j + 1;
    } else if (ch === "'" || ch === '"') {
      const end =
        ch === "'"
          ? psSingleQuoteEnd(text, j)
          : psDoubleQuoteScan(text, j, level + 1);
      if (end === -1) return -1;
      j = end - 1;
    } else if (
      ch === '#' ||
      (ch === '@' && (text[j + 1] === '"' || text[j + 1] === "'"))
    ) {
      return -1;
    }
  }
  return -1;
}
function psDoubleQuoteScan(text: string, i: number, level: number) {
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '`') {
      j++;
    } else if (ch === '$' && text[j + 1] === '(') {
      const end = psSubexpressionEnd(text, j, level);
      if (end === -1) return -1;
      j = end - 1;
    } else if (ch === '"') {
      if (text[j + 1] !== '"') return j + 1;
      j++;
    }
  }
  return -1;
}
function psHereStringEnd(text: string, i: number, quote: any) {
  const open = lineEndAt(text, i);
  if (text.slice(i + 2, open).trim() !== '') return -1;
  let at = open;
  while (at < text.length) {
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1;
    if (text.startsWith(`${quote}@`, at)) return at + 2;
    at = lineEndAt(text, at);
  }
  return -1;
}
function psBlockCommentToken(s: InspectionState) {
  const { text } = s;
  if (!psHashStartsComment(text, s.i)) return false;
  const end = text.indexOf('#>', s.i + 2);
  if (end === -1) return false;
  s.i = end + 2;
  s.lineEnd = '';
  return true;
}
function psHashToken(s: InspectionState) {
  const { text } = s;
  if (psHashStartsComment(text, s.i)) {
    s.i = lineEndAt(text, s.i);
    s.lineEnd = '';
    return true;
  }
  if (isIdentChar(text[s.i - 1]) || '-.:'.includes(text[s.i - 1]!)) {
    s.i++;
    return true;
  }
  return false;
}
function psStartsFresh(text: string) {
  if (PS_SMART_QUOTES.test(text)) return false;
  const s = { text, lineEnd: '', continued: false, i: 0 };
  while (s.i < text.length) {
    const ch = text[s.i];
    const next = text[s.i + 1];
    if (isNewline(ch!)) {
      s.continued = s.lineEnd === '`';
      s.lineEnd = '';
      s.i++;
      continue;
    }
    if (isBlank(ch!)) {
      s.i++;
      continue;
    }
    s.lineEnd = ch!;
    let ok = true;
    if (ch === '`') {
      s.i += isNewline(next!) ? 1 : 2;
    } else if (ch === '@' && (next === '"' || next === "'")) {
      ok = advanceTo(
        s as unknown as InspectionState,
        psHereStringEnd(text, s.i, next),
      );
    } else if (ch === "'" || ch === '"') {
      ok = advanceTo(
        s as unknown as InspectionState,
        ch === "'"
          ? psSingleQuoteEnd(text, s.i)
          : psDoubleQuoteScan(text, s.i, 0),
      );
    } else if (ch === '<' && next === '#') {
      ok = psBlockCommentToken(s as unknown as InspectionState);
    } else if (ch === '#') {
      ok = psHashToken(s as unknown as InspectionState);
    } else {
      s.i++;
    }
    if (!ok) return false;
  }
  return !s.continued;
}
function batchStartsFresh(text: string) {
  const lines = text.split(/\r\n|\r|\n/);
  const last = lines.length > 1 ? lines[lines.length - 2] : '';
  return !last!.endsWith('^');
}
function lineStartOf(text: string, i: number) {
  let start = i;
  while (start > 0 && !isNewline(text[start - 1]!)) start--;
  return start;
}
function windowStart(text: string, at: any) {
  const start = lineStartOf(text, at);
  if (start === 0) return 0;
  let end = start - 1;
  if (text[end] === '\n' && text[end - 1] === '\r') end--;
  return lineStartOf(text, end);
}
function windowEnd(text: string, at: any) {
  const end = lineEndAt(text, at);
  if (end >= text.length) return text.length;
  return end + (text[end] === '\r' && text[end + 1] === '\n' ? 2 : 1);
}
function occurrences(text: string, needle: string, replaceAll: any) {
  const first = text.indexOf(needle);
  if (first === -1) return null;
  let last = first;
  for (
    let at = text.indexOf(needle, first + needle.length);
    at !== -1;
    at = text.indexOf(needle, at + needle.length)
  ) {
    if (!replaceAll) return null;
    last = at;
  }
  return { first, last };
}
function trivialInFile(
  pairs: never[] | (string | boolean)[][],
  fileText: string,
  spec: InspectionSpec,
) {
  if (
    typeof fileText !== 'string' ||
    fileText.length > MAX_FILE_CHARS ||
    !spec.startsFresh
  )
    return false;
  if (spec.flavor === 'go' && fileText.includes('"C"')) return false;
  let text = fileText;
  let work = 0;
  for (const [oldString, newString, replaceAll] of pairs) {
    if (!oldString || REPLACEMENT_PATTERN.test(newString as unknown as string))
      return false;
    const found = occurrences(text, oldString as unknown as string, replaceAll);
    if (!found) return false;
    const start = windowStart(text, found.first);
    const end = windowEnd(text, found.last + (oldString as string).length);
    work += start + 2 * (end - start);
    if (end - start > MAX_WINDOW_CHARS || work > MAX_CONTEXT_WORK) return false;
    const before = text.slice(start, end);
    const after = replaceAll
      ? before.split(oldString as string).join(newString as string)
      : `${text.slice(start, found.first)}${newString}${text.slice(found.first + (oldString as string).length, end)}`;
    if (
      !isTrivialEdit(before, after, spec) ||
      !spec.startsFresh(text.slice(0, start), spec)
    )
      return false;
    text = `${text.slice(0, start)}${after}${text.slice(end)}`;
    if (text.length > MAX_FILE_CHARS) return false;
  }
  return true;
}
export {
  MAX_FILE_CHARS,
  lineEndAt,
  lineStartOf,
  cFamilyStartsFresh,
  pythonStartsFresh,
  shStartsFresh,
  psStartsFresh,
  batchStartsFresh,
  trivialInFile,
};
