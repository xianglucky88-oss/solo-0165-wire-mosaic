import { WireError } from './errors.js';
export class Sequence {
  next = 0;
  expect(value) {
    if (value !== this.next) throw new WireError('SEQUENCE', 'Nonconsecutive sequence', { expected: this.next, actual: value });
  }
  advance() { this.next += 1; }
}
