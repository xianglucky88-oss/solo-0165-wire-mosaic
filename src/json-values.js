import { readArray } from './json-array.js';
import { readObject } from './json-object.js';
import { readLiteral } from './json-literal.js';
import { readNumber } from './json-number.js';
import { readString } from './json-string.js';
export function readValue(cursor, remaining) {
  cursor.spaces();
  const char = cursor.peek();
  if (char === '{' || char === '[') {
    if (!remaining) cursor.fail('JSON depth limit');
    const child = () => readValue(cursor, remaining - 1);
    return char === '{' ? readObject(cursor, child) : readArray(cursor, child);
  }
  if (char === '"') return readString(cursor);
  if ('tfn'.includes(char ?? ' ')) return readLiteral(cursor);
  return readNumber(cursor);
}
