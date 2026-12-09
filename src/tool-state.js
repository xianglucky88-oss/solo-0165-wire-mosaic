import { ArgumentText } from './arguments.js';
export class ToolCall {
  constructor(id, name, capacity) {
    this.id = id;
    this.name = name;
    this.arguments = new ArgumentText(capacity);
  }
}
