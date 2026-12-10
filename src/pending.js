import { WireError } from './errors.js';
export class Pending {
  #live = new Map();
  #seen = new Set();
  constructor(limits) { this.limits = limits; }
  begin(call) {
    if (this.#seen.has(call.id)) throw new WireError('REUSED_ID', 'Call ID was already used');
    if (this.#live.size >= this.limits.open || this.#seen.size >= this.limits.calls) {
      throw new WireError('CALL_LIMIT', 'Call limit reached');
    }
    this.#seen.add(call.id);
    this.#live.set(call.id, call);
  }
  get(id) {
    const call = this.#live.get(id);
    if (!call) throw new WireError('NO_CALL', 'Call is not open', { id });
    return call;
  }
  close(id) { this.#live.delete(id); }
  ids() { return [...this.#live.keys()]; }
  calls() { return [...this.#live.values()]; }
  // Release the shared argument-quota reservations of every live call.
  releaseArguments() {
    for (const call of this.#live.values()) call.arguments.releaseReservation();
  }
  clear() { this.#live.clear(); this.#seen.clear(); }
}
