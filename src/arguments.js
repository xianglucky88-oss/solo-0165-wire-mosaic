import { utf8Length } from './utf8.js';
import { WireError } from './errors.js';
export class ArgumentText {
  #parts = [];
  #retain = true;
  bytes = 0;
  constructor(max) { this.max = max; }
  add(text) {
    if (typeof text !== 'string') throw new WireError('DELTA', 'Argument piece must be a string');
    const bytes = utf8Length(text);
    if (this.bytes + bytes > this.max) throw new WireError('ARG_LIMIT', 'Arguments exceed byte limit');
    this.bytes += bytes;
    // Once a duplicate key has been confirmed the call is doomed to fail at
    // commit. The accumulated text is released and later pieces are only
    // counted against the byte budget, so in-flight memory stays independent
    // of the length of the remaining parameter stream.
    if (this.#retain && bytes) this.#parts.push(text);
  }
  release() {
    this.#parts = [];
    this.#retain = false;
  }
  snapshot() { return this.#parts.join(''); }
}
