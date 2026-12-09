import { decodeRecord } from './utf8.js';
import { parseDocument } from './json-document.js';
import { WireError } from './errors.js';
export function readRecord(frame, session, depth) {
  try { return session.accept(parseDocument(decodeRecord(frame.data, frame.location), depth)); }
  catch (error) {
    if (!(error instanceof WireError)) throw error;
    throw new WireError(error.code, error.message, { ...frame.location, ...error.details });
  }
}
