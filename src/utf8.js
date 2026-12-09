import { WireError } from './errors.js';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function decodeRecord(data, location) {
  try { return decoder.decode(data); }
  catch { throw new WireError('INVALID_UTF8', 'Record contains invalid UTF-8', location); }
}
export function utf8Length(text) { return Buffer.byteLength(text, 'utf8'); }
