import { hasUnpairedSurrogate } from './unicode.js';
export function readString(cursor) {
  const start = cursor.at;
  cursor.expect('"');
  while (cursor.at < cursor.text.length) {
    const char = cursor.take();
    if (char === '\\') { cursor.take(); continue; }
    if (char !== '"') continue;
    let value;
    try { value = JSON.parse(cursor.text.slice(start, cursor.at)); }
    catch { cursor.fail('Invalid string escape or control character'); }
    if (hasUnpairedSurrogate(value)) cursor.fail('Unpaired Unicode surrogate');
    return value;
  }
  cursor.fail('Unterminated string');
}
