import { hasUnpairedSurrogate } from './unicode.js';

const WHITESPACE = new Set([' ', '\t', '\r', '\n']);

function freezeRange(start, end) {
  return Object.freeze({ start, end });
}

/**
 * Incremental duplicate-key watcher for the reassembled argument text.
 *
 * The argument document is the UTF-8 byte stream formed by concatenating the
 * `text` pieces of every delta record of one call. This scanner consumes those
 * pieces as they arrive, so a key token may be cut across any number of delta
 * records (or even in the middle of a Unicode escape) without losing its
 * position.
 *
 * Ranges are UTF-8 byte offsets into that concatenated stream and span the
 * complete JSON key token including its surrounding quotation marks; `end` is
 * exclusive. The watcher mirrors the key/scope rules of `readObject` (decoded
 * keys, per-object uniqueness) and latches on the first confirmed duplicate:
 * `feed()` returns the warning descriptor exactly once and every later feed is
 * O(1).
 */
export class DuplicateKeyWatch {
  #stack = [];
  #mode = 'meta'; // meta | string | scalar
  #token = null;
  #byte = 0; // UTF-8 bytes consumed across all pieces
  #unit = 0; // UTF-16 code units consumed across all pieces
  #retired = false;
  #rootDone = false;
  warning = null;

  constructor(depth = 48) {
    this.depth = depth;
  }

  feed(text) {
    if (this.#retired || typeof text !== 'string') return null;
    for (const char of text) {
      const unitStart = this.#unit;
      const byteStart = this.#byte;
      this.#unit += char.length;
      this.#byte += Buffer.byteLength(char, 'utf8');
      this.#onChar(char, unitStart, byteStart);
      if (this.#retired) break;
    }
    return this.warning;
  }

  #invalidate() {
    // The prefix is not a document the commit parser would accept up to this
    // point. Stay silent: the untouched full text still reaches commit and the
    // original protocol error is reported there.
    this.#retired = true;
    this.#mode = 'ignore';
    this.#token = null;
  }

  #onChar(char, unitStart, byteStart) {
    if (this.#mode === 'string') return this.#stringChar(char);
    if (this.#mode === 'scalar') return this.#scalarChar(char, unitStart, byteStart);
    if (this.#mode === 'ignore') return;
    return this.#metaChar(char, unitStart, byteStart);
  }

  #openContainer(kind) {
    const level = this.#stack.length + 1;
    if (level > this.depth) {
      this.#invalidate();
      return;
    }
    this.#stack.push({
      kind,
      stage: kind === 'object' ? 'key' : 'value', // key | colon | value | sep
      keys: kind === 'object' ? new Map() : null,
    });
  }

  #closeContainer() {
    this.#stack.pop();
    if (this.#stack.length === 0) {
      this.#rootDone = true;
      return;
    }
    this.#stack[this.#stack.length - 1].stage = 'sep';
  }

  #valueComplete() {
    const top = this.#stack[this.#stack.length - 1];
    if (top) top.stage = 'sep';
    else this.#rootDone = true;
  }

  #metaChar(char, unitStart, byteStart) {
    if (this.#rootDone) return;
    if (WHITESPACE.has(char)) return;

    const top = this.#stack[this.#stack.length - 1] ?? null;
    const stage = top ? top.stage : 'root';

    if (stage === 'key') {
      if (char === '}') { this.#closeContainer(); return; }
      if (char === '"') { this.#beginString('key', byteStart); return; }
      return this.#invalidate();
    }

    if (stage === 'colon') {
      if (char === ':') { top.stage = 'value'; return; }
      return this.#invalidate();
    }

    if (stage === 'sep') {
      const closes = (top.kind === 'object' && char === '}')
        || (top.kind === 'array' && char === ']');
      if (char === ',') {
        top.stage = top.kind === 'object' ? 'key' : 'value';
        return;
      }
      if (closes) { this.#closeContainer(); return; }
      return this.#invalidate();
    }

    // stage === 'value' or root
    if (char === '{') { this.#openContainer('object'); return; }
    if (char === '[') { this.#openContainer('array'); return; }
    if (char === '"') { this.#beginString('value', byteStart); return; }
    if (char === 't' || char === 'f' || char === 'n'
      || char === '-' || (char >= '0' && char <= '9')) {
      this.#mode = 'scalar';
      this.#token = { raw: char };
      return;
    }
    if (top?.kind === 'array' && char === ']') { this.#closeContainer(); return; }
    return this.#invalidate();
  }

  #beginString(role, startByte) {
    this.#mode = 'string';
    this.#token = { role, raw: '"', startByte, escaped: false };
  }

  #stringChar(char) {
    const token = this.#token;
    token.raw += char;
    if (token.escaped) { token.escaped = false; return; }
    if (char === '\\') { token.escaped = true; return; }
    if (char !== '"') return;
    this.#finishString();
  }

  #finishString() {
    const token = this.#token;
    this.#mode = 'meta';
    this.#token = null;

    let value;
    try {
      value = JSON.parse(token.raw);
    } catch {
      return this.#invalidate();
    }
    if (typeof value !== 'string' || hasUnpairedSurrogate(value)) return this.#invalidate();

    const range = freezeRange(token.startByte, this.#byte);

    if (token.role === 'value') {
      this.#valueComplete();
      return;
    }

    const frame = this.#stack[this.#stack.length - 1];
    if (!frame || frame.kind !== 'object') return this.#invalidate();
    frame.stage = 'colon';

    const previous = frame.keys.get(value);
    if (previous) {
      // The second key token has just closed: the duplicate is confirmed.
      this.warning = Object.freeze({
        key: value,
        first: previous,
        second: range,
        // UTF-16 code-unit index immediately after the closing quote, exactly
        // what the commit-time Cursor reports as `details.index`.
        index: this.#unit,
      });
      this.#retired = true;
      return;
    }
    frame.keys.set(value, range);
  }

  #scalarChar(char, unitStart, byteStart) {
    const ends = WHITESPACE.has(char) || char === ',' || char === '}' || char === ']';
    if (!ends) {
      this.#token.raw += char;
      return;
    }
    const raw = this.#token.raw;
    this.#mode = 'meta';
    this.#token = null;
    if (!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(raw)) {
      return this.#invalidate();
    }
    this.#valueComplete();
    this.#metaChar(char, unitStart, byteStart);
  }
}
