const values = { t: ['true', true], f: ['false', false], n: ['null', null] };
export function readLiteral(cursor) {
  const [token, value] = values[cursor.peek()];
  if (!cursor.text.startsWith(token, cursor.at)) cursor.fail('Invalid literal');
  cursor.at += token.length;
  return value;
}
