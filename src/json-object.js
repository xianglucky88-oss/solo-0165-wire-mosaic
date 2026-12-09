import { readString } from './json-string.js';
export function readObject(cursor, value) {
  const result = Object.create(null);
  cursor.expect('{');
  if (cursor.consume('}')) return result;
  do {
    cursor.spaces();
    const key = readString(cursor);
    if (Object.hasOwn(result, key)) cursor.fail(`Duplicate key ${key}`);
    cursor.expect(':');
    result[key] = value();
  } while (cursor.consume(','));
  cursor.expect('}');
  return result;
}
