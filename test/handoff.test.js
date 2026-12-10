import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolStream } from '../src/index.js';
import { WireError } from '../src/errors.js';

const encode = (packets, base = 0) => Buffer.from(
  packets.map((p, i) => JSON.stringify({ v: 1, seq: base + i, ...p }) + '\n').join(''),
);
const open = (id = 'k', tool = 'lab.classify') => ({ type: 'open', id, tool });
const delta = (text, id = 'k') => ({ type: 'delta', id, text });
const commit = (id = 'k') => ({ type: 'commit', id });
const end = { type: 'end' };

// Split bytes deterministically and hand off at every chunk boundary.
function relay(bytes, sizes, options = {}, onEvent = () => {}) {
  let stream = new ToolStream(options, onEvent);
  const streamId = stream.streamId;
  const payloads = [];
  for (let at = 0, j = 0; at < bytes.length; j++) {
    const size = sizes[j % sizes.length];
    stream.push(bytes.subarray(at, at + size));
    at += size;
    const handoff = JSON.parse(JSON.stringify(stream.handoff())); // cross-process form
    payloads.push(handoff);
    stream = ToolStream.resume(handoff, onEvent);
  }
  return { stream, streamId, payloads };
}

test('half record (including split multibyte UTF-8) resumes with identical event order', () => {
  const bytes = encode([
    open('a'), open('b'),
    delta('{"city":"广州🧪"}', 'a'),
    delta('{}', 'b'), commit('b'), commit('a'), end,
  ]);
  const direct = [];
  const one = new ToolStream({}, e => direct.push(e));
  one.push(bytes); one.finish();

  const relayed = [];
  const { stream, streamId } = relay(bytes, [1], { streamId: 'stream-A' }, e => relayed.push(e));
  assert.equal(stream.streamId, 'stream-A');
  assert.equal(streamId, 'stream-A');
  stream.finish();
  assert.deepEqual(relayed, direct);
  assert.equal(relayed.at(-1).type, 'end');
  assert.equal(relayed.find(e => e.type === 'commit' && e.id === 'a').arguments.city, '广州🧪');
});

test('delivered events appear exactly once across handoffs', () => {
  const bytes = encode([open(), delta('{}'), commit(), end]);
  const seen = [];
  let stream = new ToolStream({}, e => seen.push(e));
  // Push one full record per step, then hand off; each record must fire once only.
  for (let at = 0; at < bytes.length;) {
    const nl = bytes.indexOf(10, at);
    stream.push(bytes.subarray(at, nl + 1));
    at = nl + 1;
    const h = JSON.parse(JSON.stringify(stream.handoff()));
    stream = ToolStream.resume(h, e => seen.push(e));
  }
  stream.finish();
  assert.deepEqual(seen.map(e => e.type), ['open', 'commit', 'end']);
  assert.deepEqual(seen.map(e => e.seq), [0, 2, 3]);
});

test('old stream cannot deliver again after handoff', () => {
  const stream = new ToolStream({ streamId: 's' }, () => {});
  stream.push(encode([open()]));
  const h = stream.handoff();
  assert.equal(stream.status, 'handed-off');
  assert.throws(() => stream.push(encode([end])), { code: 'STREAM_STATE' });
  assert.throws(() => stream.handoff(), { code: 'STREAM_STATE' });
  const next = ToolStream.resume(JSON.parse(JSON.stringify(h)), () => {});
  assert.equal(next.status, 'reading');
});

test('sequence state is inherited: skipped seq after handoff still fails', () => {
  const bytes = encode([open(), delta('{}'), commit(), end]);
  const { stream } = relay(bytes.subarray(0, bytes.indexOf(10) + 1), [2]);
  const bad = Buffer.from(JSON.stringify({ v: 1, seq: 9, type: 'end' }) + '\n');
  assert.throws(() => stream.push(bad), error => {
    assert.ok(error instanceof WireError);
    assert.equal(error.code, 'SEQUENCE');
    assert.equal(error.details.expected, 1);
    assert.equal(error.details.actual, 9);
    return true;
  });
});

test('failure after handoff still points at the original stream and byte offset', () => {
  const bytes = encode([open(), delta('{"ok":1}'), commit(), end]);
  // Hand off after the first record, then send a frame with invalid UTF-8.
  const head = bytes.subarray(0, bytes.indexOf(10) + 1);
  const { stream, streamId } = relay(head, [3], { streamId: 'origin-77' });
  const corrupt = Buffer.concat([Buffer.from([0x7b, 0x22, 0xff]), Buffer.from('\n')]);
  assert.throws(() => stream.push(corrupt), error => {
    assert.equal(error.code, 'INVALID_UTF8');
    assert.equal(error.details.streamId, 'origin-77');
    assert.equal(error.details.streamId, streamId);
    // Absolute byte offset continues from the original stream, not restarted at 0.
    assert.ok(error.details.byte >= head.length);
    return true;
  });
});

test('truncated final frame is detected after handoff', () => {
  const bytes = encode([end]);
  const { stream } = relay(bytes.subarray(0, bytes.length - 1), [2]);
  assert.throws(() => stream.finish(), { code: 'TRUNCATED_FRAME' });
});

test('end state survives handoff; a finished stream cannot hand off again', () => {
  const bytes = encode([end]);
  const { stream } = relay(bytes, [2]);
  stream.finish();
  assert.equal(stream.status, 'finished');
  assert.throws(() => stream.handoff(), { code: 'STREAM_STATE' });
});

test('open-call quota and total call budget carry over across handoffs', () => {
  // open:1 — first call stays live, so a second open must be rejected after relay.
  const bytes = encode([open('a')]);
  const { stream } = relay(bytes, [1], { open: 1, calls: 2 });
  assert.throws(() => stream.push(encode([open('b')], 1)), { code: 'CALL_LIMIT' });

  // calls:1 budget consumed by a completed call before handoff; no new call afterwards.
  const done = encode([open('z'), delta('{}', 'z'), commit('z')]);
  const relayed2 = relay(done, [4], { open: 2, calls: 1 });
  assert.throws(() => relayed2.stream.push(encode([open('q')], 3)), { code: 'CALL_LIMIT' });
});

test('cancelled call releases concurrency after handoff', () => {
  const bytes = encode([open('a'), { type: 'cancel', id: 'a' }]);
  const { stream } = relay(bytes, [3], { open: 1 });
  const more = encode([open('b'), delta('{}', 'b'), commit('b'), end], 2);
  const events = [];
  const live = ToolStream.resume(
    JSON.parse(JSON.stringify(stream.handoff())),
    e => events.push(e),
  );
  live.push(more); live.finish();
  assert.deepEqual(events.map(e => e.type), ['open', 'commit', 'end']);
  assert.equal(events[1].id, 'b');
});

test('handoff size stays bounded as completed-call history grows', () => {
  const packets = [];
  for (let i = 0; i < 120; i++) {
    packets.push(open(`id${i}`), delta(`{"payload":"${'p'.repeat(300)}"}`, `id${i}`), commit(`id${i}`));
  }
  packets.push(end);
  const bytes = encode(packets);
  let stream = new ToolStream({ calls: 256, open: 4 }, () => {});
  let early = 0;
  let late = 0;
  let round = 0;
  for (let at = 0; at < bytes.length; round++) {
    const size = 23;
    stream.push(bytes.subarray(at, at + size));
    at += size;
    const h = JSON.parse(JSON.stringify(stream.handoff()));
    const packed = Buffer.byteLength(JSON.stringify(h));
    if (round === 1) early = packed;
    late = packed;
    stream = ToolStream.resume(h, () => {});
  }
  stream.finish();
  assert.ok(early > 0);
  // Late checkpoints contain no completed-call arguments; remain within 3x of early.
  assert.ok(late <= early * 3, `unbounded growth: ${early} -> ${late}`);
});

test('resume rejects malformed handoff documents', () => {
  assert.throws(() => ToolStream.resume({}, () => {}), { code: 'HANDOFF' });
  assert.throws(() => ToolStream.resume({ v: 99 }, () => {}), { code: 'HANDOFF' });
  const bytes = encode([open(), delta('{"a":1}'), commit(), end]);
  let stream = new ToolStream({ streamId: 'x' }, () => {});
  stream.push(bytes.subarray(0, 10));
  const h = stream.handoff();
  h.frames.buffer.base64 = '%%%not-base64%%%';
  assert.throws(() => ToolStream.resume(h, () => {}), { code: 'HANDOFF' });
});

test('resume wraps non-wire corruption into a HANDOFF error', () => {
  const bytes = encode([open()]);
  let stream = new ToolStream({ streamId: 'x' }, () => {});
  stream.push(bytes);
  const h = { ...stream.handoff(), streamId: 42 };
  assert.throws(() => ToolStream.resume(h, () => {}), { code: 'HANDOFF' });
});

test('limits embedded in the handoff are reused and cannot drift', () => {
  const bytes = encode([open('a')]);
  const { stream, payloads } = relay(bytes, [2], { open: 1, calls: 1, frame: 1024, arguments: 2048, depth: 6 });
  const h = payloads.at(-1);
  assert.deepEqual(h.limits, { frame: 1024, arguments: 2048, depth: 6, open: 1, calls: 1 });
  assert.throws(() => stream.push(encode([open('b')], 1)), { code: 'CALL_LIMIT' });
});
