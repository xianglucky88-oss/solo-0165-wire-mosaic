import { WireError } from './errors.js';
export class Sequence {
  next = 0;
  expect(value) {
    if (value !== this.next) throw new WireError('SEQUENCE', 'Nonconsecutive sequence', { expected: this.next, actual: value });
  }
  advance() { this.next += 1; }
  snapshot() { return { next: this.next }; }
  static restore(state) {
    const sequence = new Sequence();
    sequence.next = state.next;
    return sequence;
  }
}
