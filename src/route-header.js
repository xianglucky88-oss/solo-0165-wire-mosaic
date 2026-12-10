import { SESSION_ID_RE } from './identifiers.js';

// Session discriminator field names accepted at the front of a record.
// The canonical protocol field is `session`; the aliases only make the
// receiver tolerant of equivalent wiring on the wire.
export const SESSION_KEYS = Object.freeze([
  'session',
  'sessionId',
  'sid',
  'route',
  'routeId',
  'channel',
  'lane',
]);

const WHITESPACE = /[ \t\r\n]/;

function isSpace(code) {
  return code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a;
}

// Read a JSON string token starting at `start` (the opening quote).
// Returns the decoded value and the index just after the closing quote,
// or null when the prefix ends inside the token (more bytes needed).
function readStringToken(text, start) {
  if (text[start] !== '"') return null;
  let i = start + 1;
  let value = '';
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') return { value, end: i + 1 };
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) return null;
      if (next === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          // Malformed escape; let the strict JSON parser report it. Treat the
          // token as complete enough for attribution purposes by skipping on.
          return { value: value + text.slice(i, i + 6), end: Math.min(i + 6, text.length) };
        }
        value += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      const escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
      value += escapes[next] ?? next;
      i += 2;
      continue;
    }
    value += ch;
    i += 1;
  }
  return null;
}

// Skip over a complete JSON value starting at `i`. Returns the index after
// the value, or null when the prefix is truncated. Strings are scanned by
// index only so a very long body never causes quadratic work.
function skipValue(text, i) {
  while (i < text.length && isSpace(text.charCodeAt(i))) i += 1;
  if (i >= text.length) return null;
  const ch = text[i];
  if (ch === '"') {
    let j = i + 1;
    while (j < text.length) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '"') return j + 1;
      j += 1;
    }
    return null;
  }
  if (ch === '{' || ch === '[') {
    const open = ch;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let j = i;
    while (j < text.length) {
      const c = text[j];
      if (c === '"') {
        const token = readStringToken(text, j);
        if (!token) return null;
        j = token.end;
        continue;
      }
      if (c === open) depth += 1;
      else if (c === close) {
        depth -= 1;
        if (depth === 0) return j + 1;
      }
      j += 1;
    }
    return null;
  }
  if (ch === '-' || (ch >= '0' && ch <= '9')) {
    const match = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    match.lastIndex = i;
    const found = match.exec(text);
    if (!found || found.index !== i) return null;
    return match.lastIndex;
  }
  for (const literal of ['true', 'false', 'null']) {
    if (text.startsWith(literal, i)) return i + literal.length;
  }
  return null;
}

// Extract the top-level owning-session marker from a record prefix.
//
// The scan is deliberately streaming and allocation-light: it only reads the
// leading envelope fields and skips ahead over other values (including a huge
// `text` body). It is safe to call with a prefix that ends in the middle of a
// record; `pending` means "feed more bytes".
//
// Returns:
//   { status: 'known', session }       a valid session id was recovered
//   { status: 'malformed', session }   the marker is present but invalid
//   { status: 'absent' }               the record is a complete object with no marker
//   { status: 'pending' }               the prefix does not yet decide ownership
export function readRouteHeader(bytes) {
  if (!bytes || bytes.length === 0) return { status: 'pending' };
  // The header grammar is ASCII; latin1 keeps byte and string indices identical.
  const text = Buffer.from(bytes).toString('latin1');

  let i = 0;
  const n = text.length;
  while (i < n && isSpace(text.charCodeAt(i))) i += 1;

  // Tolerate an explicit textual prefix framing such as `<session>:{...}` or
  // `<session>\t{...}` used by alternative wire encodings.
  if (text[i] !== '{') {
    const prefix = /^([A-Za-z0-9_-]{1,80})(?::|\t| )/.exec(text.slice(i));
    if (prefix) return { status: 'known', session: prefix[1], prefix: true };
    return { status: 'absent' };
  }

  i += 1; // opening '{'
  while (i < n) {
    while (i < n && isSpace(text.charCodeAt(i))) i += 1;
    if (i >= n) return { status: 'pending' };
    if (text[i] === '}') return { status: 'absent' };
    if (text[i] !== '"') return { status: 'pending' };

    const key = readStringToken(text, i);
    if (!key) return { status: 'pending' };
    i = key.end;

    while (i < n && isSpace(text.charCodeAt(i))) i += 1;
    if (text[i] !== ':') return { status: 'pending' };
    i += 1;
    while (i < n && isSpace(text.charCodeAt(i))) i += 1;

    if (SESSION_KEYS.includes(key.value)) {
      const value = readStringToken(text, i);
      if (!value) return { status: 'pending' };
      if (SESSION_ID_RE.test(value.value)) return { status: 'known', session: value.value };
      return { status: 'malformed', session: value.value };
    }

    const skipped = skipValue(text, i);
    if (skipped === null) return { status: 'pending' };
    i = skipped;

    while (i < n && isSpace(text.charCodeAt(i))) i += 1;
    if (text[i] === ',') { i += 1; continue; }
    if (text[i] === '}') return { status: 'absent' };
    return { status: 'pending' };
  }
  return { status: 'pending' };
}
