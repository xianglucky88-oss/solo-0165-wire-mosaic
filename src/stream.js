import { randomUUID } from 'node:crypto';
import { Frames } from './frames.js';
import { limits as buildLimits } from './limits.js';
import { Session } from './session.js';
import { readRecord } from './record.js';
import { WireError } from './errors.js';

const HANDOFF_VERSION = 1;

function streamIdOf(options) {
  const id = options.streamId ?? randomUUID();
  if (typeof id !== 'string' || id.length < 1 || id.length > 200) {
    throw new RangeError('Invalid streamId');
  }
  return id;
}

export class ToolStream {
  #status = 'reading';
  #onEvent;
  #frames;
  #session;
  #limits;
  #streamId;
  constructor(options = {}, onEvent = () => {}) {
    if (typeof onEvent !== 'function') throw new TypeError('Expected event callback');
    this.#limits = Object.freeze(buildLimits(options));
    this.#onEvent = onEvent;
    this.#streamId = streamIdOf(options);
    this.#frames = new Frames(this.#limits.frame);
    this.#session = new Session(this.#limits);
  }
  get status() { return this.#status; }
  get streamId() { return this.#streamId; }
  get limits() { return this.#limits; }
  #perform(action, next) {
    if (this.#status !== 'reading') throw new WireError('STREAM_STATE', `Stream is ${this.#status}`);
    this.#status = 'busy';
    try {
      action();
      this.#status = next;
    } catch (error) {
      this.#status = 'failed';
      this.#session.pending.clear();
      if (error instanceof WireError) {
        throw new WireError(error.code, error.message, { streamId: this.#streamId, ...error.details });
      }
      throw error;
    }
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
  // A push() boundary is the only safe handoff point: every frame produced so
  // far has already been delivered, and any undelivered bytes are still held
  // inside the frame buffer (possibly only half of one record).
  handoff() {
    if (this.#status !== 'reading') throw new WireError('STREAM_STATE', `Stream is ${this.#status}`);
    const payload = Object.freeze({
      v: HANDOFF_VERSION,
      streamId: this.#streamId,
      limits: { ...this.#limits },
      frames: this.#frames.snapshot(),
      session: this.#session.snapshot(),
    });
    this.#status = 'handed-off';
    return payload;
  }
  static resume(handoff, onEvent = () => {}) {
    if (typeof onEvent !== 'function') throw new TypeError('Expected event callback');
    if (!handoff || typeof handoff !== 'object' || handoff.v !== HANDOFF_VERSION) {
      throw new WireError('HANDOFF', 'Unsupported handoff version');
    }
    let configured;
    try {
      configured = Object.freeze(buildLimits(handoff.limits));
    } catch (error) {
      throw new WireError('HANDOFF', `Invalid limits in handoff: ${error.message}`);
    }
    let stream;
    try {
      stream = new ToolStream({ ...handoff.limits, streamId: handoff.streamId }, onEvent);
      stream.#frames = Frames.restore(handoff.frames);
      stream.#session = Session.restore(handoff.session, configured);
    } catch (error) {
      if (error instanceof WireError) {
        throw new WireError(error.code, error.message, { streamId: handoff.streamId, ...error.details });
      }
      throw new WireError('HANDOFF', `Malformed handoff document: ${error.message}`, { streamId: handoff.streamId });
    }
    return stream;
  }
}
