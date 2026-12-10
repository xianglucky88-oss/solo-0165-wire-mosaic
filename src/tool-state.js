import { ArgumentText } from './arguments.js';
import { SelectiveText } from './selective-parser.js';
export class ToolCall {
  constructor(id, name, capacity, depth, plan) {
    this.id = id;
    this.name = name;
    this.plan = plan;
    this.arguments = plan ? new SelectiveText(plan, depth, capacity) : new ArgumentText(capacity);
  }
  get selective() { return this.plan !== null; }
}
