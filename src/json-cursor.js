import { WireError } from './errors.js';
export class Cursor {
  at = 0;
  constructor(text) { this.text = text; }
  peek() { return this.text[this.at]; }
  take() { return this.text[this.at++]; }
  spaces() { while (/[ \t\r\n]/.test(this.peek() ?? '')) this.at++; }
  consume(char) {
    this.spaces();
    if (this.peek() !== char) return false;
    this.at++;
    return true;
  }
  expect(char) { if (!this.consume(char)) this.fail(`Expected ${char}`); }
  fail(message) { throw new WireError('JSON_SYNTAX', message, { index: this.at }); }
}
