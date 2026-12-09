import { utf8Length } from './utf8.js';
import { WireError } from './errors.js';
export class ArgumentText {
  #parts = [];
  bytes = 0;
  constructor(max) { this.max = max; }
  add(text) {
    if (typeof text !== 'string') throw new WireError('DELTA', 'Argument piece must be a string');
    const bytes = utf8Length(text);
    if (this.bytes + bytes > this.max) throw new WireError('ARG_LIMIT', 'Arguments exceed byte limit');
    if (bytes) this.#parts.push(text);
    this.bytes += bytes;
  }
  snapshot() { return this.#parts.join(''); }
}
