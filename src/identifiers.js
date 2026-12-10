import { WireError } from './errors.js';

export const CALL_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
export const SESSION_ID_RE = CALL_ID_RE;

export function callId(text) {
  if (typeof text !== 'string' || !CALL_ID_RE.test(text)) {
    throw new WireError('BAD_ID', 'Invalid call identifier');
  }
  return text;
}

export function sessionId(text) {
  if (typeof text !== 'string' || !SESSION_ID_RE.test(text)) {
    throw new WireError('BAD_SESSION', 'Invalid session identifier', { session: text });
  }
  return text;
}

export function isSessionId(text) {
  return typeof text === 'string' && SESSION_ID_RE.test(text);
}
