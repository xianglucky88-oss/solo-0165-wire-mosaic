import { WireError } from './errors.js';
export function toolName(text) {
  if (typeof text !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$/.test(text)) {
    throw new WireError('BAD_TOOL', 'Invalid tool name');
  }
  return text;
}
