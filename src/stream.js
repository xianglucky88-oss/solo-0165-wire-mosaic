import { Frames } from './frames.js';
import { limits } from './limits.js';
import { Session } from './session.js';
import { readRecord } from './record.js';
import { WireError } from './errors.js';
export class ToolStream {
  #status = 'reading';
  #onEvent;
  #frames;
  #session;
  #limits;
  constructor(options = {}, onEvent = () => {}) {
    if (typeof onEvent !== 'function') throw new TypeError('Expected event callback');
    this.#limits = limits(options);
    this.#onEvent = onEvent;
    this.#frames = new Frames(this.#limits.frame);
    this.#session = new Session(this.#limits);
  }
  get status() { return this.#status; }
  #perform(action, next) {
    if (this.#status !== 'reading') throw new WireError('STREAM_STATE', `Stream is ${this.#status}`);
    this.#status = 'busy';
    try { action(); this.#status = next; }
    catch (error) { this.#status = 'failed'; this.#session.pending.clear(); throw error; }
  }
  push(data) {
    this.#perform(() => {
      for (const frame of this.#frames.push(data)) {
        const result = readRecord(frame, this.#session, this.#limits.depth);
        if (result) this.#onEvent(result);
      }
    }, 'reading');
  }
  finish() {
    this.#perform(() => { this.#frames.finish(); this.#session.finish(); }, 'finished');
  }
}
