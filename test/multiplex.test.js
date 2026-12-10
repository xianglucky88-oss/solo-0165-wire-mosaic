import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolStream, consumeTools, WireError, readRouteHeader } from '../src/index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Encode records. When a packet carries `session`, seq is assigned per session
// from 0 unless the packet already provides seq (independent route sequences).
function encodeRoute(packets) {
  const perSession = new Map();
  const frames = [];
  const chunks = packets.map((p) => {
    let seq = p.seq;
    if (seq === undefined) {
      const key = p.session ?? null;
      seq = perSession.get(key) ?? 0;
      perSession.set(key, seq + 1);
    }
    const { seq: _drop, ...rest } = p;
    const obj = { v: 1, seq, ...rest };
    const line = JSON.stringify(obj) + '\n';
    const buf = Buffer.from(line);
    frames.push({ session: p.session ?? null, start: 0, length: buf.length, raw: line });
    return buf;
  });
  let at = 0;
  for (const f of frames) { f.start = at; at += f.length; }
  return { bytes: Buffer.concat(chunks), frames };
}

const R = (session, p) => ({ session, ...p });
const open = (session, id = 'k', tool = 'lab.classify') => R(session, { type: 'open', id, tool });
const delta = (session, text, id = 'k') => R(session, { type: 'delta', id, text });
const commit = (session, id = 'k') => R(session, { type: 'commit', id });
const end = (session) => R(session, { type: 'end' });
const connEnd = { type: 'end' };

function runCollect(bytes, sizes, options = {}) {
  const events = [];
  const thrown = [];
  const stream = new ToolStream(options, (e) => events.push(e));
  let at = 0;
  let j = 0;
  try {
    while (at < bytes.length) {
      const size = sizes[j % sizes.length];
      j += 1;
      try {
        stream.push(bytes.subarray(at, at + size));
      } catch (e) {
        thrown.push(e);
      }
      at += size;
    }
    stream.finish();
  } catch (e) {
    thrown.push(e);
  }
  return { events, thrown, status: stream.status, stream };
}

function outcomeLog(result) {
  return [
    ...result.events.map((e) => ({
      kind: 'event',
      type: e.type,
      session: e.session ?? null,
      id: e.id ?? null,
      code: e.code ?? null,
      byte: e.byte ?? null,
      record: e.record ?? null,
      state: e.state ?? null,
    })),
    ...result.thrown.map((e) => ({ kind: 'throw', code: e.code, byte: e.details?.byte ?? null, record: e.details?.record ?? null, session: e.details?.session ?? null })),
  ];
}

// ---------------------------------------------------------------------------
// Early attribution header probe
// ---------------------------------------------------------------------------

test('route header is recoverable from a prefix before the body is complete', () => {
  const full = '{"v":1,"seq":0,"session":"lane-7","type":"delta","id":"k","text":"' + 'x'.repeat(5000);
  assert.equal(readRouteHeader(Buffer.from(full.slice(0, 20))).status, 'pending');
  const cutAt = full.indexOf('"lane-7"') + '"lane-7"'.length + 1;
  const known = readRouteHeader(Buffer.from(full.slice(0, cutAt)));
  assert.deepEqual(known, { status: 'known', session: 'lane-7' });
  // A huge skipped body before a late marker still scans correctly on full data.
  const late = '{"v":1,"seq":0,"type":"delta","text":"' + 'y'.repeat(3000) + '","session":"z9"}';
  assert.equal(readRouteHeader(Buffer.from(late)).session, 'z9');
  assert.equal(readRouteHeader(Buffer.from('{"v":1,"seq":0,"type":"end"}')).status, 'absent');
  assert.equal(readRouteHeader(Buffer.from('{"session":"bad id!"}')).status, 'malformed');
});

// ---------------------------------------------------------------------------
// Independent routes
// ---------------------------------------------------------------------------

test('two interleaved sessions advance independently with overlapping call ids', () => {
  const { bytes } = encodeRoute([
    open('s1'), open('s2'), // both sessions use the same call id 'k'
    delta('s1', '{"city":"广州'), delta('s2', '{}'),
    commit('s2'),
    delta('s1', '🧪"}'), commit('s1'),
    end('s2'), end('s1'),
  ]);
  const sizeSets = [[1], [3], [5, 7, 2], [64], [4096]];
  const logs = sizeSets.map((sizes) => {
    const r = runCollect(bytes, sizes, { calls: 64 });
    assert.equal(r.thrown.length, 0, JSON.stringify(r.thrown.map((e) => e.code)));
    return r.events;
  });
  for (const events of logs) assert.deepEqual(events, logs[0]);

  const events = logs[0];
  const commits = events.filter((e) => e.type === 'commit');
  assert.deepEqual(commits.map((e) => [e.session, e.id]), [['s2', 'k'], ['s1', 'k']]);
  const a = commits.find((e) => e.session === 's1');
  assert.equal(a.arguments.city, '广州🧪');
  assert.ok(Object.isFrozen(a.arguments));
  assert.deepEqual(events.filter((e) => e.type === 'end').map((e) => e.session), ['s2', 's1']);
  // Every delivered record event belongs to one of the two sessions.
  assert.ok(events.length > 0);
  assert.equal(events.every((e) => typeof e.session === 'string'), true);
});

test('legacy records without a session marker keep the exact single-session shape', () => {
  const bytes = Buffer.from([
    JSON.stringify({ v: 1, seq: 0, type: 'open', id: 'k', tool: 'lab.classify' }) + '\n',
    JSON.stringify({ v: 1, seq: 1, type: 'delta', id: 'k', text: '{}' }) + '\n',
    JSON.stringify({ v: 1, seq: 2, type: 'commit', id: 'k' }) + '\n',
    JSON.stringify({ v: 1, seq: 3, type: 'end' }) + '\n',
  ].join(''));
  const r = runCollect(bytes, [1]);
  assert.equal(r.thrown.length, 0);
  assert.deepEqual(r.events.map((e) => e.type), ['open', 'commit', 'end']);
  assert.equal(r.events[0].session, undefined);
  assert.equal(r.events[1].session, undefined);
});

// ---------------------------------------------------------------------------
// Shared in-flight quota
// ---------------------------------------------------------------------------

test('shared argument quota failure isolates the route and releases budget to others', () => {
  const { bytes } = encodeRoute([
    open('A', 'a'),
    delta('A', '{"a":1}', 'a'),          // 7 bytes reserved against an 8-byte quota
    delta('A', '1234567890', 'a'),       // pushes the shared quota over -> ARG_LIMIT
    open('B', 'b'),
    delta('B', '{}', 'b'),               // 2 bytes must fit after A releases
    commit('B', 'b'),
    end('B'),
  ]);
  const r = runCollect(bytes, [2, 5, 1], { arguments: 8, open: 8, calls: 64 });
  const errors = r.events.filter((e) => e.type === 'error');
  assert.equal(errors.length, 1, JSON.stringify(errors));
  assert.equal(errors[0].code, 'ARG_LIMIT');
  assert.equal(errors[0].session, 'A');
  assert.ok(typeof errors[0].byte === 'number' && errors[0].byte >= 0);
  assert.ok(typeof errors[0].record === 'number');
  assert.ok(Object.isFrozen(errors[0]));

  const commits = r.events.filter((e) => e.type === 'commit');
  assert.deepEqual(commits.map((e) => e.session), ['B']);
  assert.deepEqual({ ...commits[0].arguments }, {});
  assert.equal(r.status, 'finished');
  assert.equal(r.thrown.length, 0);
  // The failed route is marked dead and holds no calls.
  const aState = r.stream.routes.find((x) => x.session === 'A');
  assert.equal(aState.failed, true);
  assert.deepEqual(aState.open, []);
});

test('quota failure order and locations are invariant to byte splitting', () => {
  const { bytes, frames } = encodeRoute([
    open('A', 'a'), delta('A', '{"a":1}', 'a'), delta('A', '1234567890', 'a'),
    open('B', 'b'), delta('B', '{}', 'b'), commit('B', 'b'), end('B'),
  ]);
  const logs = [[1], [2], [3, 1, 4], [7], [4096]].map((sizes) => outcomeLog(runCollect(bytes, sizes, { arguments: 8 })));
  for (const log of logs) assert.deepEqual(log, logs[0]);
  const err = logs[0].find((x) => x.kind === 'event' && x.type === 'error');
  assert.equal(err.code, 'ARG_LIMIT');
  assert.equal(err.session, 'A');
  // The failing delta is frame index 2 (open=0, good delta=1, bad delta=2).
  assert.equal(err.record, 2);
  assert.equal(err.byte, frames[2].start);
});

// ---------------------------------------------------------------------------
// Oversized attributed records
// ---------------------------------------------------------------------------

test('oversized record with known session fails only that route and keeps the connection alive', () => {
  const bigText = 'p'.repeat(2000);
  const { bytes, frames } = encodeRoute([
    open('B', 'b'), delta('B', '{}', 'b'), commit('B', 'b'),
    R('A', { type: 'delta', id: 'a', text: JSON.stringify(bigText) }), // oversized frame
    open('B', 'b2', 'lab.classify'), delta('B', '{}', 'b2'), commit('B', 'b2'),
    end('B'),
  ]);
  // Give the bad A record its own call open so attribution is purely header-based
  // for the frame fault (the frame never reaches dispatch).
  const sizes = [[1], [3], [7, 13, 5], [256], [1000]];
  const logs = sizes.map((sz) => {
    const r = runCollect(bytes, sz, { frame: 256 });
    const errs = r.events.filter((e) => e.type === 'error');
    assert.equal(errs.length, 1, `sizes=${JSON.stringify(sz)} errors=${JSON.stringify(errs)}`);
    assert.equal(errs[0].code, 'FRAME_LIMIT');
    assert.equal(errs[0].session, 'A');
    assert.equal(errs[0].byte, frames[3].start);
    assert.equal(errs[0].record, 3);
    const commits = r.events.filter((e) => e.type === 'commit').map((e) => [e.session, e.id]);
    assert.deepEqual(commits, [['B', 'b'], ['B', 'b2']]);
    assert.equal(r.status, 'finished');
    assert.equal(r.thrown.length, 0);
    return outcomeLog(r);
  });
  for (const log of logs) assert.deepEqual(log, logs[0]);
});

test('oversized unattributable record is a connection failure and the stream dies', () => {
  const bigText = 'q'.repeat(2000);
  const bytes = Buffer.from([
    JSON.stringify({ v: 1, seq: 0, type: 'open', id: 'k', tool: 'lab.classify' }) + '\n',
    JSON.stringify({ v: 1, seq: 1, type: 'delta', id: 'k', text: JSON.stringify(bigText) }) + '\n',
    JSON.stringify({ v: 1, seq: 2, type: 'commit', id: 'k' }) + '\n',
  ].join(''));

  // One-shot delivery: the unattributable overflow is a fatal connection fault.
  const stream = new ToolStream({ frame: 256 }, () => {});
  assert.throws(() => stream.push(bytes), (e) => {
    assert.ok(e instanceof WireError);
    assert.equal(e.code, 'FRAME_LIMIT');
    assert.equal(e.details.record, 1);
    return true;
  });
  assert.equal(stream.status, 'failed');
  assert.throws(() => stream.push(Buffer.from('{}\n')), { code: 'STREAM_STATE' });

  // The fatal position is identical under every byte splitting.
  const positions = [[1], [2], [3, 1, 4], [256], [1000]].map((sizes) => {
    const s = new ToolStream({ frame: 256 }, () => {});
    let at = 0;
    let j = 0;
    let first = null;
    while (at < bytes.length) {
      const size = sizes[j % sizes.length];
      j += 1;
      try { s.push(bytes.subarray(at, at + size)); }
      catch (e) { if (!first) first = { code: e.code, byte: e.details?.byte, record: e.details?.record }; }
      at += size;
    }
    return first;
  });
  for (const p of positions) assert.deepEqual(p, { code: 'FRAME_LIMIT', byte: positions[0].byte, record: 1 });
});

test('invalid UTF-8 without a recoverable session is a connection failure with absolute offset', () => {
  const corrupt = Buffer.concat([Buffer.from([0x7b, 0x22, 0xff, 0x22]), Buffer.from('\n')]);
  const stream = new ToolStream({}, () => {});
  assert.throws(() => stream.push(corrupt), (e) => {
    assert.ok(e instanceof WireError);
    assert.equal(e.code, 'INVALID_UTF8');
    assert.equal(e.details.byte, 0);
    assert.equal(e.details.record, 0);
    return true;
  });
  assert.equal(stream.status, 'failed');
});

test('corrupt attributed frame fails its route with the original stream position', () => {
  // Valid session header prefix, then invalid UTF-8 inside the body.
  const prefix = Buffer.from('{"v":1,"seq":0,"session":"A","type":"delta","id":"a","text":"');
  const corrupt = Buffer.concat([prefix, Buffer.from([0xff, 0xfe]), Buffer.from('"\n')]);
  const events = [];
  const stream = new ToolStream({}, (e) => events.push(e));
  stream.push(corrupt);
  const reports = events.filter((e) => e.type === 'error');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].code, 'INVALID_UTF8');
  assert.equal(reports[0].session, 'A');
  assert.equal(reports[0].record, 0);
  assert.equal(reports[0].byte, 0);
  // Sibling route still completes afterwards.
  const good = encodeRoute([open('B', 'b'), delta('B', '{}', 'b'), commit('B', 'b'), end('B')]).bytes;
  stream.push(good);
  stream.finish();
  assert.deepEqual(events.filter((e) => e.type === 'commit').map((e) => e.session), ['B']);
  assert.equal(stream.status, 'finished');
});

// ---------------------------------------------------------------------------
// Global ordering invariance under arbitrary byte splitting
// ---------------------------------------------------------------------------

test('mixed success and route-failure order is identical for every split', () => {
  const { bytes } = encodeRoute([
    open('A', 'a'), open('B', 'b'),
    delta('A', '{"ok":1}', 'a'), delta('B', '{}', 'b'),
    commit('B', 'b'),
    delta('A', '1234567890', 'a'), // A quota failure (arguments: 8 below)
    commit('A', 'a'),               // never reached: A is dead
    end('B'),
    open('C', 'c'), delta('C', '{}', 'c'), commit('C', 'c'), end('C'),
  ]);
  const sizeSets = [
    [1], [2], [3], [5], [8], [13], [64], [256], [10000],
    [1, 2, 3, 5, 7, 11],
  ];
  const logs = sizeSets.map((sizes) => outcomeLog(runCollect(bytes, sizes, { arguments: 16, open: 8 })));
  for (const log of logs) assert.deepEqual(log, logs[0]);
  // Concrete ordering assertions: B commit before A error; C commit after.
  const seq = logs[0].map((x) => `${x.kind}:${x.type ?? x.code}:${x.session ?? ''}`);
  const bCommit = seq.findIndex((s) => s === 'event:commit:B');
  const aError = seq.findIndex((s) => s === 'event:error:A');
  const cCommit = seq.findIndex((s) => s === 'event:commit:C');
  assert.ok(bCommit >= 0 && aError > bCommit && cCommit > aError, seq.join(' | '));
});

// ---------------------------------------------------------------------------
// consumeTools integration
// ---------------------------------------------------------------------------

test('consumeTools delivers multiplexed events from chunk sources', async () => {
  const { bytes } = encodeRoute([
    open('s1', 'k'), delta('s1', '{}', 'k'), commit('s1', 'k'), end('s1'),
    open('s2', 'k'), delta('s2', '{"n":2}', 'k'), commit('s2', 'k'), end('s2'),
  ]);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 37) chunks.push(bytes.subarray(i, i + 37));
  const events = [];
  await consumeTools(chunks, (e) => events.push(e));
  assert.deepEqual(
    events.filter((e) => e.type === 'commit').map((e) => [e.session, { ...e.arguments }]),
    [['s1', {}], ['s2', { n: 2 }]],
  );
  assert.equal(events.at(-1).type, 'end');
});

// The benchmark's canonical encoder numbers seq globally over the packet array.
// Multiplex routes must accept that interleaved global counter as well as a
// per-route counter.
test('global connection seq numbering across interleaved routes is accepted', () => {
  const packets = [
    { type: 'open', session: 'a', id: 'k', tool: 'lab.classify' }, // global seq 0
    { type: 'open', session: 'b', id: 'k', tool: 'lab.classify' }, // 1
    { type: 'delta', session: 'a', id: 'k', text: '{"n":1}' },    // 2
    { type: 'delta', session: 'b', id: 'k', text: '{}' },          // 3
    { type: 'commit', session: 'b', id: 'k' },                     // 4
    { type: 'commit', session: 'a', id: 'k' },                     // 5
    { type: 'end', session: 'b' },                                 // 6
    { type: 'end', session: 'a' },                                 // 7
  ];
  const bytes = Buffer.from(packets.map((p, i) => JSON.stringify({ v: 1, seq: i, ...p }) + '\n').join(''));
  for (const sizes of [[1], [3], [5, 2], [4096]]) {
    const r = runCollect(bytes, sizes);
    assert.equal(r.thrown.length, 0, JSON.stringify(r.thrown.map((e) => e.code)));
    assert.deepEqual(
      r.events.filter((e) => e.type === 'commit').map((e) => e.session),
      ['b', 'a'],
    );
    assert.equal(r.events.some((e) => e.type === 'error'), false);
    assert.equal(r.status, 'finished');
  }
});

test('sequence regression within one route fails only that route', () => {
  const bytes = Buffer.from([
    JSON.stringify({ v: 1, seq: 0, session: 'a', type: 'open', id: 'k', tool: 'lab.classify' }) + '\n',
    JSON.stringify({ v: 1, seq: 0, session: 'a', type: 'delta', id: 'k', text: '{}' }) + '\n', // repeated seq -> SEQUENCE
    JSON.stringify({ v: 1, seq: 0, session: 'b', type: 'open', id: 'k', tool: 'lab.classify' }) + '\n',
    JSON.stringify({ v: 1, seq: 1, session: 'b', type: 'delta', id: 'k', text: '{}' }) + '\n',
    JSON.stringify({ v: 1, seq: 2, session: 'b', type: 'commit', id: 'k' }) + '\n',
    JSON.stringify({ v: 1, seq: 3, session: 'b', type: 'end' }) + '\n',
  ].join(''));
  const r = runCollect(bytes, [1]);
  const errs = r.events.filter((e) => e.type === 'error');
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, 'SEQUENCE');
  assert.equal(errs[0].session, 'a');
  assert.deepEqual(r.events.filter((e) => e.type === 'commit').map((e) => e.session), ['b']);
  assert.equal(r.status, 'finished');
});
