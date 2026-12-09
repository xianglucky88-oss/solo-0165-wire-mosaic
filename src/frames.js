import { FrameBuffer } from './frame-buffer.js';
import { BytePosition } from './offsets.js';
import { WireError } from './errors.js';
export class Frames {
  #position = new BytePosition();
  constructor(capacity) { this.buffer = new FrameBuffer(capacity); }
  *push(chunk) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError('Expected Uint8Array');
    let from = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] !== 10) continue;
      this.#append(chunk.subarray(from, i));
      yield { data: this.buffer.take(), location: this.#position.endFrame() };
      from = i + 1;
    }
    this.#append(chunk.subarray(from));
  }
  #append(data) {
    this.buffer.append(data, this.#position.current());
    this.#position.advance(data.length);
  }
  finish() {
    if (this.buffer.length) throw new WireError('TRUNCATED_FRAME', 'Final newline missing', this.#position.current());
  }
}
