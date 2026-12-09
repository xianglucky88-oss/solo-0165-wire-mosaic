import { Cursor } from './json-cursor.js';
import { readValue } from './json-values.js';
export function parseDocument(text, depth) {
  const cursor = new Cursor(text);
  const value = readValue(cursor, depth);
  cursor.spaces();
  if (cursor.at !== text.length) cursor.fail('Trailing JSON content');
  return value;
}
export function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
