import { WireError } from './errors.js';
import { ToolCall } from './tool-state.js';
export class Pending {
  #live = new Map();
  #total = 0;
  constructor(limits) { this.limits = limits; }
  begin(call) {
    if (this.#live.has(call.id)) throw new WireError('REUSED_ID', 'Call ID is already in use');
    if (this.#live.size >= this.limits.open || this.#total >= this.limits.calls) {
      throw new WireError('CALL_LIMIT', 'Call limit reached');
    }
    this.#live.set(call.id, call);
    this.#total += 1;
  }
  get(id) {
    const call = this.#live.get(id);
    if (!call) throw new WireError('NO_CALL', 'Call is not open', { id });
    return call;
  }
  close(id) { this.#live.delete(id); }
  ids() { return [...this.#live.keys()]; }
  clear() { this.#live.clear(); this.#total = 0; }
  snapshot() {
    return {
      total: this.#total,
      live: [...this.#live.values()].map(call => call.snapshot()),
    };
  }
  static restore(state, limits) {
    const pending = new Pending(limits);
    pending.#total = state.total;
    for (const callState of state.live) {
      const call = ToolCall.restore(callState);
      if (pending.#live.has(call.id)) throw new WireError('HANDOFF', 'Duplicate live call in handoff');
      pending.#live.set(call.id, call);
    }
    if (pending.#live.size > limits.open || pending.#total > limits.calls) {
      throw new WireError('HANDOFF', 'Restored calls exceed configured limits');
    }
    return pending;
  }
}
