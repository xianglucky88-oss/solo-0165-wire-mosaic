import { envelope } from './envelope.js';
import { dispatch } from './protocol.js';
import { Sequence } from './sequence.js';
import { Pending } from './pending.js';
import { WireError } from './errors.js';
export class Session {
  #sequence = new Sequence();
  #ended = false;
  #features;
  constructor(limits, features = {}) {
    this.limits = limits;
    this.#features = features;
    this.pending = new Pending(limits);
  }
  accept(value) {
    if (this.#ended) throw new WireError('AFTER_END', 'Event received after session end');
    const packet = envelope(value);
    this.#sequence.expect(packet.seq);
    const event = dispatch(packet, this.pending, this.limits, this.#features);
    this.#sequence.advance();
    this.#ended = packet.type === 'end';
    return event;
  }
  finish() {
    if (!this.#ended) throw new WireError('MISSING_END', 'Session end is missing', { open: this.pending.ids() });
  }
}
