import { utf8Length } from './utf8.js';
import { WireError } from './errors.js';

export class ArgumentText {
  #parts = [];
  #bytes = 0;
  #reserved = 0;
  #quota;
  constructor(max, quota = null) {
    this.max = max;
    this.#quota = quota;
  }
  get bytes() { return this.#bytes; }
  add(text) {
    if (typeof text !== 'string') throw new WireError('DELTA', 'Argument piece must be a string');
    const bytes = utf8Length(text);
    if (bytes) {
      if (this.#quota) {
        // The shared quota enforces the caller-given in-flight budget across
        // all sessions; a rejected piece reserves nothing.
        this.#quota.reserve(bytes);
      } else if (this.#bytes + bytes > this.max) {
        throw new WireError('ARG_LIMIT', 'Arguments exceed byte limit');
      }
      this.#parts.push(text);
      this.#bytes += bytes;
      this.#reserved += bytes;
    }
  }
  // Release the bytes this call currently holds against the shared quota.
  releaseReservation() {
    if (this.#quota && this.#reserved > 0) {
      this.#quota.release(this.#reserved);
      this.#reserved = 0;
    }
  }
  snapshot() { return this.#parts.join(''); }
}
