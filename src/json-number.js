const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
export function readNumber(cursor) {
  number.lastIndex = cursor.at;
  const token = number.exec(cursor.text);
  if (!token) cursor.fail('Invalid number');
  cursor.at = number.lastIndex;
  const value = Number(token[0]);
  if (!Number.isFinite(value)) cursor.fail('Nonfinite number');
  return value;
}
