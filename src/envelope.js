import { isRecord } from './json-document.js';
import { WireError } from './errors.js';
export function envelope(value) {
  if (!isRecord(value) || value.v !== 1 || typeof value.type !== 'string') {
    throw new WireError('ENVELOPE', 'Expected a version 1 event object');
  }
  if (!Number.isSafeInteger(value.seq) || value.seq < 0) throw new WireError('SEQUENCE', 'Bad sequence number');
  return value;
}
