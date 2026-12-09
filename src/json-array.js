export function readArray(cursor, value) {
  const result = [];
  cursor.expect('[');
  if (cursor.consume(']')) return result;
  do { result.push(value()); } while (cursor.consume(','));
  cursor.expect(']');
  return result;
}
