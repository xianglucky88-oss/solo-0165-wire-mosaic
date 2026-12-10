import { compileSubscriptions } from './subscriptions.js';

const defaults = Object.freeze({ frame: 65536, arguments: 262144, depth: 48, open: 32, calls: 4096 });
export function limits(options = {}) {
  const result = Object.fromEntries(Object.entries(defaults).map(([key, value]) => {
    const limit = options[key] ?? value;
    if (!Number.isSafeInteger(limit) || limit < 1 || (key === 'depth' && limit > 256)) {
      throw new RangeError(`Invalid ${key} limit`);
    }
    return [key, limit];
  }));
  result.subscriptions = compileSubscriptions(options.subscriptions);
  return result;
}
