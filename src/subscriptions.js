import { toolName } from './tool-name.js';
import { buildTrie } from './selection-trie.js';

export function parsePath(text) {
  if (typeof text !== 'string') throw new TypeError('Subscription path must be a string');
  const segments = text.split('.');
  if (!segments.length || segments.some(part => part === '')) {
    throw new TypeError(`Invalid subscription path: ${text}`);
  }
  return segments;
}

export class SubscriptionBook {
  #tools;
  constructor(tools) { this.#tools = tools; }
  planFor(tool) { return this.#tools.get(tool) ?? null; }
}

export function compileSubscriptions(input) {
  if (input == null) return new SubscriptionBook(new Map());
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('subscriptions must map tool names to subscription paths');
  }
  const tools = new Map();
  for (const [tool, raw] of Object.entries(input)) {
    toolName(tool);
    const list = Array.isArray(raw) ? raw : [raw];
    if (!list.every(path => typeof path === 'string')) {
      throw new TypeError(`Subscription paths for ${tool} must be strings`);
    }
    tools.set(tool, buildTrie(list.map(parsePath)));
  }
  return new SubscriptionBook(tools);
}
