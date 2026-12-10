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
  snapshot() {
    return { max: this.max, length: this.length, base64: this.take().toString('base64') };
  }
  static restore(state) {
    const buffer = new FrameBuffer(state.max);
    const bytes = Buffer.from(state.base64, 'base64');
    if (bytes.length !== state.length) throw new WireError('HANDOFF', 'Frame buffer length mismatch');
    buffer.append(bytes, 0);
    return buffer;
  }
}
