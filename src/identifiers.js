import { WireError } from './errors.js';
export function callId(text) {
  if (typeof text !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(text)) {
    throw new WireError('BAD_ID', 'Invalid call identifier');
  }
  return text;
}
