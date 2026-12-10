import { FrameBuffer } from './frame-buffer.js';
import { BytePosition } from './offsets.js';
import { WireError } from './errors.js';
import { readRouteHeader } from './route-header.js';

// Leading bytes kept purely for session attribution. The ownership marker is
// part of the record header and must be recoverable before the (possibly huge)
// body is collected; this sniff is independent of the frame byte budget.
const SNIFF_LIMIT = 8192;

export class Frames {
  #position = new BytePosition();
  #buffer;
  #skipping = false;
  #skipLocation = null;
  #sniffPieces = [];
  #sniffLength = 0;
  #session = null;
  #headerState = 'pending';

  constructor(capacity) { this.#buffer = new FrameBuffer(capacity); }

  // Yields, in byte-stream order:
  //   { kind: 'frame', data, location }        a complete, buffered record
  //   { kind: 'fault', error, location, session }
  //                                            an oversized record that was
  //                                            resynchronized at its LF; when
  //                                            `session` is set the fault is
  //                                            attributable to one route.
  *push(chunk) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError('Expected Uint8Array');
    let from = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] !== 10) continue;
      const segment = chunk.subarray(from, i);
      yield* this.#completeAtLf(segment);
      from = i + 1;
    }
    this.#accumulateTail(chunk.subarray(from));
  }

  #feedHeader(segment) {
    if (this.#headerState === 'known' || this.#headerState === 'absent' || this.#headerState === 'malformed') return;
    const room = SNIFF_LIMIT - this.#sniffLength;
    if (room <= 0 || segment.length === 0) return;
    const piece = Buffer.from(segment.subarray(0, Math.min(segment.length, room)));
    this.#sniffPieces.push(piece);
    this.#sniffLength += piece.length;
    const header = readRouteHeader(Buffer.concat(this.#sniffPieces));
    if (header.status !== 'pending') {
      this.#headerState = header.status;
      this.#session = header.status === 'known' ? header.session : null;
    }
  }

  #ingest(segment) {
    this.#feedHeader(segment);
    if (this.#skipping) {
      // The oversized frame is being discarded; still account for its bytes.
      this.#position.advance(segment.length);
      return;
    }
    try {
      this.#buffer.append(segment, this.#position.current());
      this.#position.advance(segment.length);
    } catch (error) {
      if (!(error instanceof WireError) || error.code !== 'FRAME_LIMIT') throw error;
      // Frame budget exceeded before the record body was complete. Keep scanning
      // to the terminating LF so later records stay reachable; attribution was
      // already recovered from the leading header sniff.
      this.#skipping = true;
      this.#skipLocation = this.#position.current();
      this.#position.advance(segment.length);
      this.#buffer.reset();
    }
  }

  *#completeAtLf(segment) {
    this.#ingest(segment);
    const location = this.#position.endFrame();
    if (this.#skipping) {
      this.#skipping = false;
      const session = this.#session;
      this.#resetFrame();
      const details = { ...location };
      if (session) details.session = session;
      const error = new WireError('FRAME_LIMIT', 'Record is too large', details);
      yield { kind: 'fault', error, location, session };
      return;
    }
    const data = this.#buffer.take();
    this.#resetFrame();
    yield { kind: 'frame', data, location, session: null };
  }

  #accumulateTail(segment) {
    if (segment.length) this.#ingest(segment);
  }

  #resetFrame() {
    this.#sniffPieces = [];
    this.#sniffLength = 0;
    this.#session = null;
    this.#headerState = 'pending';
    this.#skipLocation = null;
  }

  finish() {
    if (this.#skipping) {
      throw new WireError('TRUNCATED_FRAME', 'Final newline missing', this.#skipLocation ?? this.#position.current());
    }
    if (this.#buffer.length) {
      throw new WireError('TRUNCATED_FRAME', 'Final newline missing', this.#position.current());
    }
  }
}
