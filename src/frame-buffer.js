import { WireError } from './errors.js';
export class FrameBuffer {
  #pieces = [];
  length = 0;
  constructor(max) { this.max = max; }
  append(bytes, location) {
    if (this.length + bytes.length > this.max) throw new WireError('FRAME_LIMIT', 'Record is too large', location);
    if (!bytes.length) return;
    this.#pieces.push(Buffer.from(bytes));
    this.length += bytes.length;
  }
  take() {
    const contents = Buffer.concat(this.#pieces, this.length);
    this.#pieces = [];
    this.length = 0;
    return contents;
  }
  // Discard the partially accumulated frame (used after an overflow fault so
  // the pump can resynchronize at the next LF).
  reset() {
    this.#pieces = [];
    this.length = 0;
  }
}
