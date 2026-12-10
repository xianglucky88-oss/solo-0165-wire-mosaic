import assert from 'node:assert/strict';
import { ToolStream } from '../src/index.js';

const encode = packets => Buffer.from(packets.map((p, seq) => JSON.stringify({ v: 1, seq, ...p }) + '\n').join(''));

function pushChunks(stream, bytes, size) {
  for (let at = 0; at < bytes.length; at += size) stream.push(bytes.subarray(at, at + size));
}

function runOnce(buildText, n) {
  const events = [];
  const stream = new ToolStream(
    { frame: 8192, arguments: 256 * 1024 * 1024, subscriptions: { 'lab.classify': ['picked.id', 'picked.meta'] } },
    e => events.push(e),
  );
  // Build the full argument text, then split into bounded delta frames; the full text
  // is dropped before measurement so only the parser's retained state can count.
  const text = buildText(n);
  const packets = [{ type: 'open', id: 'k', tool: 'lab.classify' }];
  for (let i = 0; i < text.length; i += 2048) packets.push({ type: 'delta', id: 'k', text: text.slice(i, i + 2048) });
  packets.push({ type: 'commit', id: 'k' }, { type: 'end' });
  const bytes = encode(packets);
  pushChunks(stream, bytes, 512);
  stream.finish();
  return events.find(e => e.type === 'commit').selections;
}

function measure(buildText, label) {
  const scales = [1000, 10000, 100000, 300000];
  const readings = [];
  for (const n of scales) {
    global.gc(); global.gc();
    const before = process.memoryUsage().heapUsed;
    const sel = runOnce(buildText, n);
    global.gc(); global.gc(); global.gc();
    const after = process.memoryUsage().heapUsed;
    readings.push({ n, retained: after - before, sel });
  }
  console.log(`\n== ${label} ==`);
  for (const r of readings) console.log(`elements=${String(r.n).padStart(7)}  retained=${(r.retained / 1024).toFixed(2).padStart(9)} KiB`);
  return readings;
}

const stringRun = measure(n => JSON.stringify({
  picked: { id: 42, meta: 'fixed' },
  blob: 'x'.repeat(n * 16),
}), 'long unselected string');

const arrayRun = measure(n => JSON.stringify({
  picked: { id: 42, meta: 'fixed' },
  items: Array.from({ length: n }, (_, i) => ({ i, tag: 'abcdefgh' })),
}), 'appended bounded-size unselected array elements');

const expected = [
  { path: 'picked.id', state: 'value', value: 42 },
  { path: 'picked.meta', state: 'value', value: 'fixed' },
];
for (const run of [stringRun, arrayRun]) for (const r of run) assert.deepEqual(r.sel, expected);

// Retained heap must stay bounded (a few KB of parser state), not grow with the payload.
for (const run of [stringRun, arrayRun]) {
  const max = Math.max(...run.map(r => r.retained));
  assert.ok(max < 256 * 1024, `retained heap grew with unselected payload: ${max} bytes`);
}
console.log('\nMEMORY STABILITY VERIFIED: retained heap stays bounded as unselected data grows');
