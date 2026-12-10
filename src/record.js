import { decodeRecord } from './utf8.js';
import { parseDocument } from './json-document.js';
import { WireError } from './errors.js';

// Decode and fully parse one complete frame, annotating every wire error with
// the absolute stream location ({ byte, record }).
export function parseFrame(frame, depth) {
  try {
    return parseDocument(decodeRecord(frame.data, frame.location), depth);
  } catch (error) {
    if (!(error instanceof WireError)) throw error;
    throw new WireError(error.code, error.message, { ...frame.location, ...error.details });
  }
}

export function readRecord(frame, session, depth) {
  return session.accept(parseFrame(frame, depth));
}
