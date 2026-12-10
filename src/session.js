import { envelope } from './envelope.js';
import { dispatch } from './protocol.js';
import { Sequence } from './sequence.js';
import { Pending } from './pending.js';
import { WireError } from './errors.js';

// One independently advancing tool session (route) multiplexed onto a single
// inference connection. Each route owns its sequence counter and its call
// lifecycle; the argument byte quota is shared at the connection level.
export class Session {
  #sequence;
  #ended = false;
  #failed = false;
  #failure = null;
  constructor(limits, quota = null, id = null, sequence = null) {
    this.limits = limits;
    this.quota = quota;
    this.id = id; // null for the legacy/connection-scoped default route
    this.pending = new Pending(limits);
    this.#sequence = sequence ?? new Sequence();
  }
  get failed() { return this.#failed; }
  get failure() { return this.#failure; }
  get ended() { return this.#ended; }
  accept(value) {
    if (this.#failed) {
      throw new WireError('ROUTE_FAILED', `Session ${this.id ?? ''} has already failed`, {
        ...(this.id == null ? {} : { session: this.id }),
        causeCode: this.#failure?.code ?? null,
      });
    }
    if (this.#ended) {
      throw new WireError('AFTER_END', 'Event received after session end', this.#location());
    }
    const packet = envelope(value);
    this.#sequence.expect(packet.seq);
    const event = dispatch(packet, this.pending, this.limits, this.quota, this.id);
    this.#sequence.advance();
    this.#ended = packet.type === 'end';
    return event;
  }
  // Mark the route dead and return every in-flight argument reservation to the
  // shared quota so sibling routes can keep delivering.
  fail(error) {
    if (!this.#failed) {
      this.#failed = true;
      this.#failure = error;
      this.pending.releaseArguments();
      this.pending.clear();
    }
    return this.#failure;
  }
  finish() {
    if (!this.#ended) {
      throw new WireError('MISSING_END', 'Session end is missing', {
        open: this.pending.ids(),
        ...(this.id == null ? {} : { session: this.id }),
      });
    }
  }
  #location() {
    return this.id == null ? {} : { session: this.id };
  }
}
