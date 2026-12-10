import { Frames } from './frames.js';
import { BytePosition } from './offsets.js';
import { limits as buildLimits } from './limits.js';
import { Session } from './session.js';
import { MonotonicSequence } from './sequence.js';
import { parseFrame } from './record.js';
import { InFlightQuota } from './quota.js';
import { readRouteHeader } from './route-header.js';
import { isSessionId } from './identifiers.js';
import { WireError } from './errors.js';

const DEFAULT_ROUTE = null;

export class ToolStream {
  #status = 'reading';
  #onEvent;
  #onRouteError;
  #frames;
  #session; // connection-scoped default route for records without a session marker
  #routes = new Map(); // session id -> Session (independently advancing routes)
  #quota;
  #limits;
  #streamId;
  #multiplex = false;
  #endSeen = false;
  #routeFailures = [];

  constructor(options = {}, onEvent = () => {}, onRouteError = null) {
    if (typeof onEvent !== 'function') throw new TypeError('Expected event callback');
    if (onRouteError != null && typeof onRouteError !== 'function') {
      throw new TypeError('Expected route-error callback');
    }
    this.#limits = Object.freeze(buildLimits(options));
    this.#onEvent = onEvent;
    this.#onRouteError = onRouteError ?? (typeof options.onRouteError === 'function' ? options.onRouteError : null);
    this.#streamId = options.streamId ?? null;
    if (this.#streamId != null && (typeof this.#streamId !== 'string' || this.#streamId.length < 1 || this.#streamId.length > 200)) {
      throw new RangeError('Invalid streamId');
    }
    this.#quota = new InFlightQuota(this.#limits.arguments);
    this.#frames = new Frames(this.#limits.frame);
    this.#session = new Session(this.#limits, this.#quota, DEFAULT_ROUTE);
  }

  get status() { return this.#status; }
  get streamId() { return this.#streamId; }
  get limits() { return this.#limits; }
  // Ordered frozen reports of route-contained failures, in connection order.
  get routeFailures() { return [...this.#routeFailures]; }
  // Snapshot of route lifecycle state (diagnostics/tests).
  get routes() {
    const snapshot = [{ session: null, failed: this.#session.failed, ended: this.#session.ended, open: this.#session.pending.ids() }];
    for (const [id, route] of this.#routes) {
      snapshot.push({ session: id, failed: route.failed, ended: route.ended, open: route.pending.ids() });
    }
    return snapshot;
  }

  push(data) {
    if (this.#status !== 'reading') throw new WireError('STREAM_STATE', `Stream is ${this.#status}`);
    this.#status = 'busy';
    try {
      for (const frame of this.#frames.push(data)) {
        if (frame.kind === 'frame') this.#handleFrame(frame);
        else this.#handleFrameFault(frame.error, frame.location, frame.session);
      }
      this.#status = 'reading';
    } catch (error) {
      this.#status = 'failed';
      this.#teardownAll();
      if (error instanceof WireError && this.#streamId && error.details?.streamId === undefined) {
        throw new WireError(error.code, error.message, { streamId: this.#streamId, ...error.details });
      }
      throw error;
    }
  }

  finish() {
    if (this.#status !== 'reading') throw new WireError('STREAM_STATE', `Stream is ${this.#status}`);
    this.#status = 'busy';
    try {
      this.#frames.finish();
      if (this.#multiplex) this.#finishMultiplex();
      else this.#session.finish();
      this.#status = 'finished';
    } catch (error) {
      this.#status = 'failed';
      this.#teardownAll();
      if (error instanceof WireError && this.#streamId && error.details?.streamId === undefined) {
        throw new WireError(error.code, error.message, { streamId: this.#streamId, ...error.details });
      }
      throw error;
    }
  }
  #routeFor(session) {
    if (session == null) return this.#session;
    let route = this.#routes.get(session);
    if (!route) {
      route = new Session(this.#limits, this.#quota, session, new MonotonicSequence());
      this.#routes.set(session, route);
    }
    return route;
  }

  #handleFrame(frame) {
    const { location } = frame;
    const header = readRouteHeader(frame.data);

    let value;
    try {
      value = parseFrame(frame, this.#limits.depth);
    } catch (error) {
      // The body may be unreadable (bad UTF-8 / JSON), but the leading header
      // can still name the owning route.
      const session = header.status === 'known' ? header.session : null;
      this.#reportFailure(error, { location, session });
      return;
    }

    const parsedSession = typeof value.session === 'string' ? value.session : null;
    const session = isSessionId(parsedSession)
      ? parsedSession
      : (header.status === 'known' ? header.session : null);
    if (session != null) this.#multiplex = true;

    // An untagged `end` on a multiplexed connection is the connection-level
    // terminator: it must close every route, and it stays on the legacy
    // connection sequence space rather than a route counter.
    if (value.type === 'end' && session == null && this.#multiplex) {
      this.#assertAllRoutesClosed();
      const event = Object.freeze({ type: 'end', seq: value.seq });
      this.#endSeen = true;
      this.#onEvent(event);
      return;
    }

    try {
      const route = this.#routeFor(session);
      const event = route.accept(value);
      if (event) {
        if (event.type === 'end') this.#endSeen = true;
        this.#onEvent(event);
      }
    } catch (error) {
      this.#reportFailure(error, { location, session });
    }
  }

  #handleFrameFault(error, location, session) {
    if (session != null) this.#multiplex = true;
    this.#reportFailure(error, { location, session });
  }

  // Two-tier failure policy:
  //  * a record with a recoverable, valid owning session fails only that route:
  //    the route is torn down (releasing its shared quota) and a frozen error
  //    event is delivered in connection order; the connection keeps reading.
  //  * a record whose ownership can never be established is a connection fault:
  //    it propagates to the caller and marks the whole stream failed.
  #reportFailure(error, { location, session }) {
    if (!(error instanceof WireError)) throw error;

    const attributable = session != null && isSessionId(session);
    if (!attributable) {
      const annotated = error.details && error.details.byte !== undefined
        ? error
        : new WireError(error.code, error.message, { ...location, ...error.details });
      throw annotated;
    }

    const route = this.#routeFor(session);
    route.fail(error);

    const details = error.details ?? {};
    const report = Object.freeze({
      type: 'error',
      code: error.code,
      message: error.message,
      ...details,
      session,
      byte: location?.byte ?? details.byte,
      record: location?.record ?? details.record,
    });
    this.#routeFailures.push(report);
    this.#onEvent(report);
    if (this.#onRouteError) this.#onRouteError(report);
  }

  #assertAllRoutesClosed() {
    const open = [];
    for (const callId of this.#session.pending.ids()) open.push({ session: null, id: callId });
    for (const [session, route] of this.#routes) {
      for (const id of route.pending.ids()) open.push({ session, id });
    }
    if (open.length) {
      throw new WireError('OPEN_CALLS', 'Connection ended with pending calls', { open });
    }
  }

  #finishMultiplex() {
    // Byte stream end: frame integrity was already checked. The only remaining
    // hard invariant is that no call is still in flight on any route. Per-route
    // `end` records (or one connection `end`) are delivered as records above;
    // their presence is not required to close a multiplexed byte stream.
    this.#assertAllRoutesClosed();
  }

  #teardownAll() {
    this.#session.pending.releaseArguments();
    this.#session.pending.clear();
    for (const route of this.#routes.values()) {
      route.fail(new WireError('STREAM_FAILED', 'Connection failed'));
    }
    this.#quota.reset();
  }
}

// Re-exported for callers that want the location type directly.
export { BytePosition };
