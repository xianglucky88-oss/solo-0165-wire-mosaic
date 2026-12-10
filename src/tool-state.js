import { ArgumentText } from './arguments.js';
export class ToolCall {
  constructor(id, name, capacity, watch = null) {
    this.id = id;
    this.name = name;
    this.arguments = new ArgumentText(capacity);
    // Optional incremental duplicate-key watcher (only when warnings enabled).
    this.watch = watch;
    // Set once the watcher confirms a duplicate; carries the commit-time error
    // descriptor so the original protocol error is still reported at commit.
    this.duplicate = null;
  }
}
