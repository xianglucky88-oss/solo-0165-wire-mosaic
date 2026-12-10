import { WireError } from './errors.js';

// Connection-wide byte budget shared by every tool session (route) and every
// open call. Bytes are reserved while argument text is being accumulated and
// released when a call commits, cancels, or its route fails and is torn down.
export class InFlightQuota {
  #used = 0;

  constructor(max) {
    if (!Number.isSafeInteger(max) || max < 1) {
      throw new RangeError('Invalid argument quota');
    }
    this.max = max;
  }

  get used() { return this.#used; }
  get remaining() { return this.max - this.#used; }

  reserve(bytes, context = {}) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
      throw new WireError('ARG_LIMIT', 'Argument byte count must be a non-negative integer');
    }
    if (this.#used + bytes > this.max) {
      throw new WireError('ARG_LIMIT', 'Shared in-flight argument quota exceeded', {
        limit: this.max,
        used: this.#used,
        requested: bytes,
        ...context,
      });
    }
    this.#used += bytes;
    return bytes;
  }

  release(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return;
    this.#used = Math.max(0, this.#used - bytes);
  }

  reset() { this.#used = 0; }
}
