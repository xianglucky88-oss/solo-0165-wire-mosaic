import { parseDocument } from './json-document.js';
import { freezeValue } from './immutable.js';
import { WireError } from './errors.js';
import { trieChild } from './selection-trie.js';

const SKIP_NONE = 0;
const SKIP_STRING = 1;
const SKIP_LITERAL = 2;
const SKIP_NUMBER = 3;
const SKIP_KEY = 4;
const CAPTURE = 5;

const LITERALS = { t: 'true', f: 'false', n: 'null' };
const STRICT_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export class SelectiveText {
  #plan;
  #depth;
  #maxBytes;
  bytes = 0;
  #phase = 'value';
  #rootKind = '';
  #stack = [];
  #mode = SKIP_NONE;
  #keyBuffer = '';
  #escaped = false;
  #unicodeLeft = 0;
  #highSurrogate = false;
  #literalToken = '';
  #literalAt = 0;
  #numberBuffer = '';
  #capture = null;
  #pendingChar = '';
  #captured = new Map();
  constructor(plan, depth, maxBytes) {
    this.#plan = plan;
    this.#depth = depth;
    this.#maxBytes = maxBytes;
  }
  add(text) {
    if (typeof text !== 'string') throw new WireError('DELTA', 'Argument piece must be a string');
    const size = Buffer.byteLength(text, 'utf8');
    if (this.bytes + size > this.#maxBytes) throw new WireError('ARG_LIMIT', 'Arguments exceed byte limit');
    this.bytes += size;
    for (const char of text) {
      this.#step(char);
      if (this.#pendingChar) {
        const again = this.#pendingChar;
        this.#pendingChar = '';
        this.#step(again);
      }
    }
  }
  finalize() {
    if (this.#mode !== SKIP_NONE || this.#stack.length) {
      const wrongShape = this.#rootKind && this.#rootKind !== '{';
      throw new WireError(wrongShape ? 'ARG_SHAPE' : 'JSON_SYNTAX',
        wrongShape ? 'Arguments must form a JSON object' : 'Incomplete JSON document');
    }
    if (this.#phase !== 'done' || this.#rootKind !== '{') {
      throw new WireError('ARG_SHAPE', 'Arguments must form a JSON object');
    }
    const entries = [];
    for (const item of this.#walk(this.#plan)) entries.push(this.#resolve(item));
    entries.sort((a, b) => a.order - b.order);
    return entries.map(({ order, ...entry }) => Object.freeze(entry));
  }
  *#walk(node) {
    if (node.terminal) for (const item of node.terminal) yield item;
    for (const child of node.children.values()) yield* this.#walk(child);
  }
  #resolve(item) {
    const path = item.path;
    let node = item.node;
    let depth = path.length;
    let value;
    while (node) {
      if (this.#captured.has(node)) { value = this.#captured.get(node); break; }
      node = node.parent;
      depth -= 1;
    }
    if (value === undefined) return { order: item.order, path: path.join('.'), state: 'missing' };
    for (let i = depth; i < path.length; i++) {
      const segment = path[i];
      if (value === null || typeof value !== 'object' || !(segment in value)) {
        return { order: item.order, path: path.join('.'), state: 'missing' };
      }
      value = value[segment];
    }
    return { order: item.order, path: path.join('.'), state: 'value', value };
  }
  #frame() { return this.#stack[this.#stack.length - 1] ?? null; }
  #scalarSegment() {
    const frame = this.#frame();
    if (!frame) return '';
    return frame.kind === '[' ? String(frame.index) : frame.lastKey;
  }
  #step(char) {
    if (this.#mode === CAPTURE) return this.#captureStep(char);
    if (this.#mode === SKIP_STRING) return this.#stringStep(char, false);
    if (this.#mode === SKIP_KEY) return this.#keyStringStep(char);
    if (this.#mode === SKIP_LITERAL) return this.#literalStep(char);
    if (this.#mode === SKIP_NUMBER) return this.#numberStep(char);
    if (this.#phase === 'done') return this.#fail('Trailing JSON content');
    if (this.#isSpace(char)) return;
    switch (this.#phase) {
      case 'value': return this.#valueStep(char);
      case 'key': return this.#keyPhaseStep(char);
      case 'colon':
        if (char !== ':') this.#fail('Expected :');
        this.#phase = 'value';
        return;
      case 'after': return this.#afterStep(char);
      default: return this.#fail('Unexpected JSON input');
    }
  }
  #isSpace(char) { return char === ' ' || char === '\t' || char === '\r' || char === '\n'; }
  #valueStep(char) {
    const frame = this.#frame();
    if (frame && char === ']' && frame.kind === '[') {
      if (frame.sawEntry) this.#fail('Trailing comma in array');
      this.#closeContainer();
      return;
    }
    let target;
    if (!frame) {
      target = this.#plan;
      if (!this.#rootKind) this.#rootKind = char === '"' ? 'string' : 'scalar';
    }
    else if (frame.kind === '[') target = frame.base ? trieChild(frame.base, this.#scalarSegment()) : null;
    else target = frame.node;
    if (char === '{' || char === '[') {
      if (this.#stack.length >= this.#depth) this.#fail('JSON depth limit');
      if (!frame) {
        this.#rootKind = char;
        target = this.#plan;
      }
      if (target && target.terminal) {
        this.#beginCapture(target, 'container', char);
        return;
      }
      this.#stack.push({ kind: char, base: target, node: target, index: 0, lastKey: '', keys: null, sawEntry: false });
      this.#phase = 'value';
      if (char === '{') this.#phase = 'key';
      return;
    }
    if (char === '"') {
      if (target && target.terminal) return this.#beginCapture(target, 'string', '"');
      this.#mode = SKIP_STRING;
      this.#resetStringState();
      return;
    }
    if (char === 't' || char === 'f' || char === 'n') {
      if (target && target.terminal) return this.#beginCapture(target, 'scalar', char);
      this.#mode = SKIP_LITERAL;
      this.#literalToken = LITERALS[char];
      this.#literalAt = 1;
      return;
    }
    if (char === '-' || (char >= '0' && char <= '9')) {
      if (target && target.terminal) return this.#beginCapture(target, 'scalar', char);
      this.#mode = SKIP_NUMBER;
      this.#numberBuffer = char;
      return;
    }
    this.#fail('Unexpected JSON token');
  }
  #beginCapture(node, kind, first = '') {
    this.#mode = CAPTURE;
    const cap = { node, kind, buffer: first, depth: 0, inString: false, escaped: false };
    if (kind === 'string') { cap.inString = true; }
    this.#capture = cap;
  }
  #captureStep(char) {
    const cap = this.#capture;
    if (cap.kind === 'string') {
      cap.buffer += char;
      if (cap.escaped) { cap.escaped = false; return; }
      if (char === '\\') { cap.escaped = true; return; }
      if (char === '"') this.#finishCapture();
      return;
    }
    if (cap.kind === 'scalar') {
      if (this.#isSpace(char) || char === ',' || char === '}' || char === ']') {
        if (!this.#isSpace(char)) this.#pendingChar = char;
        this.#finishCapture();
        return;
      }
      cap.buffer += char;
      return;
    }
    cap.buffer += char;
    if (cap.inString) {
      if (cap.escaped) { cap.escaped = false; return; }
      if (char === '\\') { cap.escaped = true; return; }
      if (char === '"') cap.inString = false;
      return;
    }
    if (char === '"') { cap.inString = true; return; }
    if (char === '{' || char === '[') { cap.depth += 1; return; }
    if (char === '}' || char === ']') {
      if (cap.depth === 0) { this.#finishCapture(); return; }
      cap.depth -= 1;
    }
  }
  #finishCapture() {
    const cap = this.#capture;
    const remaining = this.#depth - this.#stack.length;
    const value = freezeValue(parseDocument(cap.buffer, remaining));
    this.#captured.set(cap.node, value);
    this.#capture = null;
    this.#mode = SKIP_NONE;
    this.#afterScalar();
  }
  #resetStringState() {
    this.#escaped = false;
    this.#unicodeLeft = 0;
    this.#highSurrogate = false;
  }
  #stringStep(char, isKey) {
    if (this.#escaped) {
      if (this.#unicodeLeft) {
        if (!/[0-9a-fA-F]/.test(char)) this.#fail('Invalid unicode escape');
        this.#unicodeLeft -= 1;
        if (this.#unicodeLeft === 0) this.#escaped = false;
        return;
      }
      if (isKey) this.#keyBuffer += char;
      this.#escaped = false;
      if (char === 'u') { this.#unicodeLeft = 4; this.#escaped = true; }
      return;
    }
    if (char === '\\') {
      if (isKey) this.#keyBuffer += char;
      this.#escaped = true;
      return;
    }
    if (char === '"') {
      this.#mode = SKIP_NONE;
      this.#highSurrogate = false;
      if (isKey) this.#finishKey();
      else this.#afterScalar();
      return;
    }
    if (char.charCodeAt(0) < 0x20) this.#fail('Invalid control character in string');
    this.#surrogateCheck(char);
    if (isKey) this.#keyBuffer += char;
  }
  #surrogateCheck(char) {
    const code = char.charCodeAt(0);
    if (code >= 0xD800 && code <= 0xDBFF) {
      if (this.#highSurrogate) this.#fail('Unpaired Unicode surrogate');
      this.#highSurrogate = true;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      if (!this.#highSurrogate) this.#fail('Unpaired Unicode surrogate');
      this.#highSurrogate = false;
    } else {
      this.#highSurrogate = false;
    }
  }
  #keyStringStep(char) { this.#stringStep(char, true); }
  #keyPhaseStep(char) {
    if (char === '}') {
      const frame = this.#frame();
      if (frame.sawEntry) this.#fail('Trailing comma in object');
      this.#closeContainer();
      return;
    }
    if (char === '"') {
      this.#mode = SKIP_KEY;
      this.#keyBuffer = '';
      this.#resetStringState();
      return;
    }
    this.#fail('Expected object key');
  }
  #finishKey() {
    let key;
    try { key = JSON.parse(`"${this.#keyBuffer}"`); }
    catch { this.#fail('Invalid string escape or control character'); }
    const frame = this.#frame();
    frame.keys ??= new Set();
    if (frame.keys.has(key)) this.#fail(`Duplicate key ${key}`);
    frame.keys.add(key);
    frame.lastKey = key;
    frame.node = trieChild(frame.base, key);
    frame.sawEntry = false;
    this.#phase = 'colon';
  }
  #literalStep(char) {
    const token = this.#literalToken;
    if (this.#literalAt < token.length && char === token[this.#literalAt]) {
      this.#literalAt += 1;
      if (this.#literalAt === token.length) {
        this.#mode = SKIP_NONE;
        this.#afterScalar();
      }
      return;
    }
    if (this.#isSpace(char) && this.#literalAt === token.length) {
      this.#mode = SKIP_NONE;
      this.#afterScalar();
      return;
    }
    this.#fail('Invalid literal');
  }
  #numberStep(char) {
    if (/[0-9+\-.eE]/.test(char)) { this.#numberBuffer += char; return; }
    if (!STRICT_NUMBER.test(this.#numberBuffer) || !Number.isFinite(Number(this.#numberBuffer))) {
      this.#fail('Invalid number');
    }
    this.#numberBuffer = '';
    this.#mode = SKIP_NONE;
    this.#afterScalar();
    if (!this.#isSpace(char)) this.#pendingChar = char;
  }
  #afterScalar() {
    this.#phase = 'after';
  }
  #afterStep(char) {
    const frame = this.#frame();
    if (char === ',') {
      if (!frame) this.#fail('Unexpected comma');
      if (frame.kind === '{') { frame.sawEntry = true; this.#phase = 'key'; }
      else { frame.sawEntry = true; frame.index += 1; this.#phase = 'value'; }
      return;
    }
    if (char === '}' || char === ']') {
      const expected = char === '}' ? '{' : '[';
      if (!frame || frame.kind !== expected) this.#fail(`Expected ${char}`);
      this.#closeContainer();
      return;
    }
    this.#fail('Unexpected JSON token');
  }
  #closeContainer() {
    const closed = this.#stack.pop();
    if (!this.#stack.length) {
      if (this.#rootKind !== '{' || closed.kind !== '{') {
        throw new WireError('ARG_SHAPE', 'Arguments must form a JSON object');
      }
      this.#phase = 'done';
      return;
    }
    this.#phase = 'after';
  }
  #fail(message) {
    throw new WireError('JSON_SYNTAX', message);
  }
}
