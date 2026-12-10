import { WireError } from './errors.js';
export class Sequence {
  next = 0;
  expect(value) {
    if (value !== this.next) throw new WireError('SEQUENCE', 'Nonconsecutive sequence', { expected: this.next, actual: value });
  }
  advance() { this.next += 1; }
}

// Sequence tracker for an independently advancing route.
//
// The multiplexed wire may number records per session from 0 (each route sees
// a consecutive counter) or use one connection-wide counter (each route then
// observes a strictly increasing subsequence). Both are accepted; only
// regressions/duplicates within one route are rejected as SEQUENCE.
export class MonotonicSequence {
  #last = null;
  #pending = null;
  expect(value) {
    if (this.#last !== null && value <= this.#last) {
      throw new WireError('SEQUENCE', 'Non-increasing sequence within session', {
        expected: this.#last + 1,
        actual: value,
        previous: this.#last,
      });
    }
    this.#pending = value;
  }
  advance() {
    if (this.#pending !== null) {
      this.#last = this.#pending;
      this.#pending = null;
    }
  }
}
