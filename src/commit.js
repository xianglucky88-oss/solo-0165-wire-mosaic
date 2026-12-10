import { isRecord, parseDocument } from './json-document.js';
import { freezeValue } from './immutable.js';
import { WireError } from './errors.js';
export function committedArguments(call, depth) {
  if (call.selective) return call.arguments.finalize();
  const value = parseDocument(call.arguments.snapshot(), depth);
  if (!isRecord(value)) throw new WireError('ARG_SHAPE', 'Arguments must form a JSON object');
  return freezeValue(value);
}
