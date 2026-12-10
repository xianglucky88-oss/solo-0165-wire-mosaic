import { ArgumentText } from './arguments.js';
export class ToolCall {
  constructor(id, name, capacity) {
    this.id = id;
    this.name = name;
    this.arguments = new ArgumentText(capacity);
  }
  snapshot() {
    return { id: this.id, name: this.name, arguments: this.arguments.snapshot() };
  }
  static restore(state) {
    const call = new ToolCall(state.id, state.name, state.arguments.max);
    call.arguments = ArgumentText.restore(state.arguments);
    return call;
  }
}
