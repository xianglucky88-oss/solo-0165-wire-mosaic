import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolStream, consumeTools, WireError, DuplicateKeyWatch } from '../src/index.js';

const encode = packets => Buffer.from(packets.map((p, seq) => JSON.stringify({ v: 1, seq, ...p }) + '\n').join(''));
const open = (id = 'k', tool = 'lab.classify') => ({ type: 'open', id, tool });
const delta = (text, id = 'k') => ({ type: 'delta', id, text });
const commit = (id = 'k') => ({ type: 'commit', id });
const cancel = (id = 'k') => ({ type: 'cancel', id });
const end = { type: 'end' };
const plain = (value) => JSON.parse(JSON.stringify(value));

function run(bytes, { sizes = [64], options = {}, onWarning } = {}) {
  const events = [];
  const callbacks = [];
  const stream = new ToolStream(options, (event) => events.push(event), onWarning ? (w) => { callbacks.push(w); onWarning(w); } : undefined);
  let error = null;
  try {
    let at = 0;
    let j = 0;
    while (at < bytes.length) {
      const size = sizes[j % sizes.length];
      j += 1;
      stream.push(bytes.subarray(at, at + size));
      at += size;
    }
    stream.finish();
  } catch (e) {
    error = e;
  }
  return { events, callbacks, error, status: stream.status };
}

function bytesFor(records) { return encode(records); }

function partition(text, cuts) {
  const points = [...new Set([0, ...cuts, text.length])].sort((a, b) => a - b);
  return points.slice(0, -1).map((p, i) => text.slice(p, points[i + 1])).filter(Boolean);
}

function allPartitions(text) {
  const result = [];
  const n = text.length;
  for (let mask = 0; mask < 2 ** (n - 1); mask += 1) {
    const cuts = [];
    for (let i = 1; i < n; i += 1) if (mask & (1 << (i - 1))) cuts.push(i);
    result.push(partition(text, cuts));
  }
  return result;
}

test('warning reports exact argument-stream byte ranges when key spans delta records', () => {
  const arg = '{"a":1,"a":2}';
  // Second key token `"a"` is split: opening quote in the first delta, `a"` in the second.
  const pieces = ['{"a":1,"', 'a":2}'];
  assert.equal(pieces.join(''), arg);
  const bytes = bytesFor([open(), ...pieces.map((text) => delta(text)), commit(), end]);

  for (const sizes of [[1], [2], [3, 1, 7], [4096]]) {
    const result = run(bytes, { sizes, options: { duplicateKeyWarnings: true }, onWarning() {} });
    const warnings = result.events.filter((e) => e.type === 'duplicate-key');
    assert.equal(warnings.length, 1, `one warning for sizes ${JSON.stringify(sizes)}`);
    const w = warnings[0];
    assert.equal(w.key, 'a');
    assert.deepEqual(w.first, { start: 1, end: 4 }); // `"a"` first token
    assert.deepEqual(w.second, { start: 7, end: 10 }); // `"a"` second token
    assert.deepEqual(w.ranges, [w.first, w.second]);
    assert.deepEqual(w.occurrences, [w.first, w.second]);
    assert.equal(w.seq, pieces.length); // confirming delta is the last delta record
    assert.equal(w.id, 'k');
    assert.equal(w.tool, 'lab.classify');
    assert.equal(Object.isFrozen(w), true);
    assert.equal(Object.isFrozen(w.first), true);
    assert.equal(Object.isFrozen(w.second), true);
    assert.equal(result.callbacks.length, 1);
    assert.equal(result.callbacks[0], w);
    // The warned call still fails at commit with the original protocol error.
    assert.ok(result.error instanceof WireError);
    assert.equal(result.error.code, 'JSON_SYNTAX');
    assert.equal(result.error.message, 'Duplicate key a');
    assert.equal(result.error.details.record, 3);
    assert.equal(result.error.details.index, 10);
    assert.equal(typeof result.error.details.byte, 'number');
    assert.equal(result.status, 'failed');
  }
});

test('warning payload is identical under every delta partition and outer byte split', () => {
  const arg = '{"name":"α","n":1,"\\u006eame":"β"}';
  const t2 = arg.indexOf('"\\u006eame"');
  const expected = {
    key: 'name',
    first: {
      start: Buffer.byteLength(arg.slice(0, 1)),
      end: Buffer.byteLength(arg.slice(0, 1 + '"name"'.length)),
    },
    second: {
      start: Buffer.byteLength(arg.slice(0, t2)),
      end: Buffer.byteLength(arg.slice(0, t2 + 11)),
    },
  };
  assert.deepEqual(expected.first, { start: 1, end: 7 });
  assert.deepEqual(expected.second, { start: 19, end: 30 });

  // Direct watcher sweep over every possible UTF-16 cut of the SHORT document.
  const short = '{"a":1,"a":2}';
  const shortRef = new DuplicateKeyWatch(48).feed(short);
  assert.deepEqual({ key: shortRef.key, first: shortRef.first, second: shortRef.second }, {
    key: 'a', first: { start: 1, end: 4 }, second: { start: 7, end: 10 },
  });
  for (const pieces of allPartitions(short)) {
    const watch = new DuplicateKeyWatch(48);
    let found = null;
    for (const piece of pieces) {
      const out = watch.feed(piece);
      if (out) { found = out; break; }
    }
    assert.ok(found, `duplicate found for partition ${JSON.stringify(pieces)}`);
    assert.deepEqual({ key: found.key, first: found.first, second: found.second },
      { key: 'a', first: { start: 1, end: 4 }, second: { start: 7, end: 10 } },
      `ranges for partition ${JSON.stringify(pieces)}`);
    // Further feeds must not produce a second warning.
    assert.equal(watch.feed('"x":999,'), null);
  }

  // For the longer Unicode/escape document, sweep every single-cut partition
  // plus targeted multi-cut partitions around the split key token.
  const longPartitions = [];
  for (let i = 1; i < arg.length; i += 1) longPartitions.push(partition(arg, [i]));
  longPartitions.push(partition(arg, [t2 + 1, t2 + 3, t2 + 7, t2 + 9]));
  longPartitions.push(partition(arg, [5, 12, t2, t2 + 5, t2 + 10]));
  for (const pieces of longPartitions) {
    const watch = new DuplicateKeyWatch(48);
    let found = null;
    for (const piece of pieces) {
      const out = watch.feed(piece);
      if (out) { found = out; break; }
    }
    assert.ok(found, `duplicate found for partition ${JSON.stringify(pieces)}`);
    assert.deepEqual({ key: found.key, first: found.first, second: found.second }, expected,
      `ranges for partition ${JSON.stringify(pieces)}`);
  }

  // End-to-end: selected partitions x outer chunkings give the same event.
  const partitions = [
    [arg],
    partition(arg, [t2 + 1, t2 + 3, t2 + 7, t2 + 9]),
    partition(arg, [5, 12, t2, t2 + 5, t2 + 10]),
    arg.split(''), // every UTF-16 unit its own delta record
  ];
  const payloads = new Set();
  for (const pieces of partitions) {
    const bytes = bytesFor([open(), ...pieces.map((text) => delta(text)), commit(), end]);
    for (const sizes of [[1], [7, 49, 3], [10000], [2, 5, 13]]) {
      const result = run(bytes, { sizes, options: { duplicateKeyWarnings: true } });
      const w = result.events.find((e) => e.type === 'duplicate-key');
      assert.ok(w);
      const { type, seq, ...shape } = w;
      payloads.add(JSON.stringify(shape));
      assert.equal(result.error.code, 'JSON_SYNTAX');
      assert.equal(result.error.details.index, 29);
    }
  }
  assert.equal(payloads.size, 1, 'warning shape stable across partitions and chunkings');
});

test('unicode escapes and raw Unicode spellings decode to the same key', () => {
  const arg = '{"x":1,"\\u0078":2}';
  const pieces = [arg.slice(0, arg.indexOf('"\\u0078"') + 2), arg.slice(arg.indexOf('"\\u0078"') + 2)];
  const bytes = bytesFor([open(), delta(pieces[0]), delta(pieces[1]), commit(), end]);
  const result = run(bytes, { sizes: [1], options: { duplicateKeyWarnings: true } });
  const w = result.events.find((e) => e.type === 'duplicate-key');
  assert.ok(w);
  assert.equal(w.key, 'x');
  // First token `"x"` bytes [1,4); second token `"x"` is 8 ASCII bytes.
  assert.deepEqual(w.first, { start: 1, end: 4 });
  const secondStart = Buffer.byteLength(arg.slice(0, arg.indexOf('"\\u0078"')));
  assert.deepEqual(w.second, { start: secondStart, end: secondStart + 8 });
});

test('duplicate scope is per object: nested and sibling objects are independent', () => {
  // Same key in two different objects -> no warning, commit succeeds.
  const distinct = bytesFor([open(), delta('{"x":1,"o":{"x":2}}'), commit(), end]);
  const ok = run(distinct, { options: { duplicateKeyWarnings: true } });
  assert.equal(ok.error, null);
  assert.equal(ok.events.some((e) => e.type === 'duplicate-key'), false);
  const committed = ok.events.find((e) => e.type === 'commit');
  assert.deepEqual(plain(committed.arguments), { x: 1, o: { x: 2 } });
  assert.ok(Object.isFrozen(committed.arguments));

  // Same key repeated inside a nested object -> one warning with inner ranges.
  const nested = bytesFor([open(), delta('{"o":{"x":1,"x":2},"x":3}'), commit(), end]);
  const r1 = run(nested, { options: { duplicateKeyWarnings: true } });
  const warnings = r1.events.filter((e) => e.type === 'duplicate-key');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].key, 'x');
  // Inner pair positions within the argument bytes.
  assert.deepEqual(warnings[0].first, { start: 6, end: 9 }); // `"x"` inside {"o":{...
  assert.deepEqual(warnings[0].second, { start: 12, end: 15 });
  assert.equal(r1.error.code, 'JSON_SYNTAX');

  // Duplicate inside an array element object.
  const inArray = bytesFor([open(), delta('[{"x":1,"x":2}]'), commit(), end]);
  const r2 = run(inArray, { options: { duplicateKeyWarnings: true } });
  assert.equal(r2.events.filter((e) => e.type === 'duplicate-key').length, 1);
  assert.equal(r2.error.code, 'JSON_SYNTAX');

  // Two separate objects each with a duplicate -> still one warning per call
  // (the first confirmed duplicate latches the call).
  const two = bytesFor([open(), delta('{"a":{"x":1,"x":2},"b":{"x":3,"x":4}}'), commit(), end]);
  const r3 = run(two, { options: { duplicateKeyWarnings: true } });
  const r3Warning = r3.events.find((e) => e.type === 'duplicate-key');
  assert.equal(r3.events.filter((e) => e.type === 'duplicate-key').length, 1);
  assert.equal(r3Warning.second.start, 12); // second key of the first inner object
});

test('warnings are opt-in and accepted through aliases and callbacks', () => {
  const bytes = bytesFor([open(), delta('{"a":1,"a":2}'), commit(), end]);

  const off = run(bytes, { options: {} });
  assert.equal(off.events.some((e) => e.type === 'duplicate-key'), false);
  assert.equal(off.error.code, 'JSON_SYNTAX');
  assert.equal(off.error.message, 'Duplicate key a');

  for (const options of [
    { duplicateKeyWarnings: true },
    { warnDuplicateKeys: true },
    { duplicateKeyWarning: true },
    { duplicateWarnings: true },
    { warnings: true },
    { duplicateKeys: true },
    { warnings: { duplicateKeys: true } },
  ]) {
    const r = run(bytes, { options });
    assert.equal(r.events.filter((e) => e.type === 'duplicate-key').length, 1, JSON.stringify(options));
  }

  // Dedicated option callback enables and receives the event.
  const got = [];
  const stream = new ToolStream({ onWarning: (w) => got.push(w) }, () => {});
  try { stream.push(bytes); stream.finish(); } catch {}
  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'duplicate-key');

  // The `onDuplicateKey` alias works as well.
  const gotAlias = [];
  const streamAlias = new ToolStream({ onDuplicateKey: (w) => gotAlias.push(w) }, () => {});
  try { streamAlias.push(bytes); streamAlias.finish(); } catch {}
  assert.equal(gotAlias.length, 1);
  assert.equal(gotAlias[0].key, 'a');

  // Third constructor argument is the warning callback.
  const got3 = [];
  const stream3 = new ToolStream({}, () => {}, (w) => got3.push(w));
  try { stream3.push(bytes); stream3.finish(); } catch {}
  assert.equal(got3.length, 1);
});

test('warning is non-fatal: interleaved calls still deliver and the warned commit keeps protocol error', () => {
  const records = [
    open('a'),
    delta('{"a":1,"a":2}', 'a'), // warning confirmed while A streams
    open('b'),
    delta('{"ok":true}', 'b'),
    commit('b'), // later-opened call commits first
    commit('a'),
    end,
  ];
  const bytes = bytesFor(records);
  const result = run(bytes, { sizes: [5], options: { duplicateKeyWarnings: true } });
  const types = result.events.map((e) => `${e.type}:${e.id ?? ''}`);
  assert.deepEqual(types, [
    'open:a',
    'duplicate-key:a',
    'open:b',
    'commit:b',
  ]);
  const bCommit = result.events.find((e) => e.type === 'commit' && e.id === 'b');
  assert.deepEqual(plain(bCommit.arguments), { ok: true });
  assert.ok(result.error instanceof WireError);
  assert.equal(result.error.code, 'JSON_SYNTAX');
  assert.equal(result.error.message, 'Duplicate key a');
  // Error location still points at A's commit record (seq 5 -> frame record 5).
  assert.equal(result.error.details.record, 5);
  assert.equal(result.error.details.index, 10);

  // Same bytes without warnings produce the identical commit failure.
  const baseline = run(bytes, { sizes: [5], options: {} });
  assert.equal(baseline.error.code, result.error.code);
  assert.equal(baseline.error.message, result.error.message);
  assert.deepEqual(baseline.error.details, result.error.details);
  // And B's successful commit was delivered in the baseline run too.
  assert.ok(baseline.events.some((e) => e.type === 'commit' && e.id === 'b'));
});

test('cancelling a warned call reports cancel and releases the concurrency quota', () => {
  const records = [
    open('k'),
    delta('{"a":1,"a":2,"tail":"' + 'x'.repeat(200) + '"}', 'k'),
    cancel('k'),
    open('s'),
    delta('{}', 's'),
    commit('s'),
    end,
  ];
  const bytes = bytesFor(records);
  const result = run(bytes, { sizes: [4], options: { open: 1, duplicateKeyWarnings: true, arguments: 1024 } });
  assert.equal(result.error, null);
  const types = result.events.map((e) => e.type);
  assert.deepEqual(types, ['open', 'duplicate-key', 'cancel', 'open', 'commit', 'end']);
  const cancelEvent = result.events.find((e) => e.type === 'cancel');
  assert.deepEqual({ id: cancelEvent.id, tool: cancelEvent.tool }, { id: 'k', tool: 'lab.classify' });
  const commitS = result.events.find((e) => e.type === 'commit' && e.id === 's');
  assert.deepEqual(plain(commitS.arguments), {});
});

test('post-warning parameters still count against the byte budget', () => {
  // The duplicate is confirmed in the first small delta (within budget); the
  // long tail arrives later and pushes the cumulative byte count over it.
  const early = '{"a":1,"a":2';
  const tail = ',"pad":"' + 'y'.repeat(60) + '"}';
  assert.equal(Buffer.byteLength(early), 12);
  assert.equal(Buffer.byteLength(early) + Buffer.byteLength(tail), 82);
  const overBytes = bytesFor([open(), delta(early), delta(tail), commit(), end]);
  const over = run(overBytes, { sizes: [3], options: { arguments: 80, duplicateKeyWarnings: true } });
  assert.ok(over.events.some((e) => e.type === 'duplicate-key'), 'warning delivered before quota overflow');
  assert.ok(over.error instanceof WireError);
  assert.equal(over.error.code, 'ARG_LIMIT');
  assert.equal(over.status, 'failed');

  // Within budget, a warned call can still be cancelled cleanly and the quota
  // is released for the next call (concurrency limit of one).
  const okBytes = bytesFor([
    open(),
    delta(early),
    delta(tail),
    cancel(),
    open('s'),
    delta('{}', 's'),
    commit('s'),
    end,
  ]);
  const ok = run(okBytes, { options: { arguments: 4096, open: 1, duplicateKeyWarnings: true } });
  assert.equal(ok.error, null);
  assert.ok(ok.events.some((e) => e.type === 'duplicate-key'));
  assert.ok(ok.events.some((e) => e.type === 'cancel'));
  assert.ok(ok.events.some((e) => e.type === 'commit' && e.id === 's'));
});

test('consumeTools delivers the warning through the async iterable API', async () => {
  const bytes = bytesFor([open(), delta('{"a":1,"a":2}'), commit(), end]);
  const events = [];
  let error = null;
  try {
    await consumeTools([bytes.subarray(0, 3), bytes.subarray(3)], (e) => events.push(e), {
      duplicateKeyWarnings: true,
    });
  } catch (e) { error = e; }
  assert.equal(error.code, 'JSON_SYNTAX');
  assert.ok(events.some((e) => e.type === 'duplicate-key' && e.key === 'a'));
});

test('a long tail after the warning is streamed without buffering the remainder', () => {
  // Large budget so quota does not trip; the tail is far longer than the prefix.
  const tail = 'z'.repeat(8 * 1024 * 1024);
  const arg = `{"a":1,"a":2,"big":"${tail}"}`;
  const bytes = bytesFor([open(), delta(arg), commit(), end]);
  const result = run(bytes, { sizes: [64 * 1024], options: { frame: 128 * 1024 * 1024, arguments: 64 * 1024 * 1024, duplicateKeyWarnings: true } });
  assert.equal(result.events.filter((e) => e.type === 'duplicate-key').length, 1);
  assert.equal(result.error.code, 'JSON_SYNTAX');
  assert.equal(result.error.details.index, 10);
});

test('escaped key characters split across records keep exact ranges and commit parity', () => {
  // Argument source contains the key `a"b` written with an escaped quote.
  const arg = '{"a\\"b":1,"a\\"b":2}';
  const second = arg.indexOf('"a\\"b"', 5);
  assert.equal(second, 10);
  // Cut the second key token after its opening quote and inside the escape.
  const pieces = partition(arg, [second + 1, second + 3]);
  const bytes = bytesFor([open(), ...pieces.map((text) => delta(text)), commit(), end]);

  const on = run(bytes, { sizes: [1, 3], options: { duplicateKeyWarnings: true } });
  const warning = on.events.find((e) => e.type === 'duplicate-key');
  assert.ok(warning);
  assert.equal(warning.key, 'a"b');
  assert.deepEqual(warning.first, { start: 1, end: 7 });
  assert.deepEqual(warning.second, { start: 10, end: 16 });
  assert.equal(on.error.code, 'JSON_SYNTAX');
  assert.equal(on.error.message, 'Duplicate key a"b');
  assert.equal(on.error.details.index, 16);

  // Same record layout with warnings disabled: identical commit failure.
  const off = run(bytes, { sizes: [1, 3], options: {} });
  assert.equal(off.events.some((e) => e.type === 'duplicate-key'), false);
  assert.equal(off.error.code, on.error.code);
  assert.equal(off.error.message, on.error.message);
  assert.deepEqual(off.error.details, on.error.details);
});

test('invalid key escape suppresses the warning and preserves the original parse error', () => {
  const arg = '{"a":1,"\\x":2}';
  const bytes = bytesFor([open(), delta(arg), commit(), end]);
  const on = run(bytes, { sizes: [1], options: { duplicateKeyWarnings: true } });
  const off = run(bytes, { sizes: [1], options: {} });
  assert.equal(on.events.some((e) => e.type === 'duplicate-key'), false);
  assert.equal(on.error.code, 'JSON_SYNTAX');
  assert.equal(on.error.message, 'Invalid string escape or control character');
  assert.deepEqual(on.error.details, off.error.details);
});
