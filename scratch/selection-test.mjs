import assert from 'node:assert/strict';
import { ToolStream } from '../src/index.js';
import { WireError } from '../src/errors.js';

const encode = packets => Buffer.from(packets.map((p, seq) => JSON.stringify({ v: 1, seq, ...p }) + '\n').join(''));
const open = (id = 'k', tool = 'lab.classify') => ({ type: 'open', id, tool });
const delta = (text, id = 'k') => ({ type: 'delta', id, text });
const commit = (id = 'k') => ({ type: 'commit', id });
const end = { type: 'end' };

function run(payload, opts, sizes = [1]) {
  const events = [];
  const stream = new ToolStream(opts, e => events.push(e));
  const bytes = encode([open(), ...(typeof payload === 'string' ? [delta(payload)] : payload.map(t => delta(t))), commit(), end]);
  for (let at = 0; at < bytes.length; ) {
    const size = sizes[Math.floor(Math.random() * sizes.length)] || 1;
    stream.push(bytes.subarray(at, at + size));
    at += size;
  }
  stream.finish();
  return events;
}

const sel = (events, path) => {
  const c = events.find(e => e.type === 'commit');
  return c.selections.find(s => s.path === path);
};

// 1. basic value + missing + explicit null
{
  const events = run('{"a":1,"b":null,"c":{"d":"x"}}', {
    subscriptions: { 'lab.classify': ['a', 'b', 'c.d', 'e', 'c.e', 'x.y'] },
  });
  const c = events.find(e => e.type === 'commit');
  assert.equal(c.arguments, undefined, 'no full arguments when subscribed');
  assert.deepEqual(sel(events, 'a'), { path: 'a', state: 'value', value: 1 });
  assert.deepEqual(sel(events, 'b'), { path: 'b', state: 'value', value: null });
  assert.deepEqual(sel(events, 'c.d'), { path: 'c.d', state: 'value', value: 'x' });
  assert.deepEqual(sel(events, 'e'), { path: 'e', state: 'missing' });
  assert.deepEqual(sel(events, 'c.e'), { path: 'c.e', state: 'missing' });
  assert.deepEqual(sel(events, 'x.y'), { path: 'x.y', state: 'missing' });
  console.log('1 ok: value / null / missing');
}

// 2. array original indices, including holes semantics
{
  const events = run('{"arr":[{"k":1},null,{"k":3}]}', {
    subscriptions: { 'lab.classify': ['arr.0.k', 'arr.1', 'arr.2.k', 'arr.9.k', 'arr.0'] },
  });
  assert.deepEqual(sel(events, 'arr.0.k'), { path: 'arr.0.k', state: 'value', value: 1 });
  assert.deepEqual(sel(events, 'arr.1'), { path: 'arr.1', state: 'value', value: null });
  assert.deepEqual(sel(events, 'arr.2.k'), { path: 'arr.2.k', state: 'value', value: 3 });
  assert.deepEqual(sel(events, 'arr.9.k'), { path: 'arr.9.k', state: 'missing' });
  assert.equal(sel(events, 'arr.0').state, 'value');
  assert.deepEqual(sel(events, 'arr.0').value, Object.assign(Object.create(null), { k: 1 }));
  console.log('2 ok: array indices');
}

// 3. overlapping paths each independently retrievable, shared frozen reference
{
  const events = run('{"c":{"d":{"e":7},"z":0}}', {
    subscriptions: { 'lab.classify': ['c', 'c.d', 'c.d.e'] },
  });
  assert.deepEqual(sel(events, 'c.d.e'), { path: 'c.d.e', state: 'value', value: 7 });
  assert.deepEqual(sel(events, 'c.d').value, Object.assign(Object.create(null), { e: 7 }));
  assert.equal(sel(events, 'c').state, 'value');
  assert.equal(sel(events, 'c').value.d, sel(events, 'c.d').value);
  assert.equal(sel(events, 'c').value.z, 0);
  assert.ok(Object.isFrozen(sel(events, 'c').value));
  assert.ok(Object.isFrozen(sel(events, 'c').value.d));
  console.log('3 ok: overlapping paths + frozen + shared ref');
}

// 4. unsubscribed tool still gets full arguments
{
  const events = run('{"a":1}', {});
  const c = events.find(e => e.type === 'commit');
  assert.deepEqual(c.arguments, Object.assign(Object.create(null), { a: 1 }));
  assert.equal(c.selections, undefined);
  console.log('4 ok: unsubscribed full arguments');
}

// 5. mixed tools on same connection
{
  const events = [];
  const stream = new ToolStream({ subscriptions: { 'sub.tool': ['x'] } }, e => events.push(e));
  const bytes = encode([
    { type: 'open', id: 'a', tool: 'sub.tool' },
    delta('{"x":9,"big":"zzz"}', 'a'),
    { type: 'commit', id: 'a' },
    { type: 'open', id: 'b', tool: 'other.tool' },
    delta('{"x":9,"big":"zzz"}', 'b'),
    { type: 'commit', id: 'b' },
    end,
  ]);
  for (let i = 0; i < bytes.length; i++) stream.push(bytes.subarray(i, i + 1));
  stream.finish();
  const [ca, cb] = events.filter(e => e.type === 'commit');
  assert.equal(ca.selections.find(s => s.path === 'x').value, 9);
  assert.equal(ca.arguments, undefined);
  assert.deepEqual(cb.arguments, Object.assign(Object.create(null), { x: 9, big: 'zzz' }));
  assert.equal(cb.selections, undefined);
  console.log('5 ok: per-tool subscription on one connection');
}

// 6. arbitrary byte splitting gives identical results
{
  const payload = '{"s":"汉🧪\\n\\"q\\"","arr":[1,true,null,{"k":[2,3]}],"miss":{"a":[]}}';
  const opts = { subscriptions: { 'lab.classify': ['s', 'arr.3.k.1', 'miss.a.0', 'nope'] } };
  const ref = run(payload, opts, [10000]).find(e => e.type === 'commit').selections;
  for (const sizes of [[1], [2], [3], [7], [13], [1, 2, 5], [64, 3]]) {
    const got = run(payload, opts, sizes).find(e => e.type === 'commit').selections;
    assert.deepEqual(got, ref, `split ${sizes}`);
  }
  assert.deepEqual(ref, [
    { path: 's', state: 'value', value: '汉🧪\n"q"' },
    { path: 'arr.3.k.1', state: 'value', value: 3 },
    { path: 'miss.a.0', state: 'missing' },
    { path: 'nope', state: 'missing' },
  ]);
  console.log('6 ok: byte-splitting equivalence + unicode');
}

// 7. validation parity: duplicate keys inside unselected region
assert.throws(() => run('{"x":{"a":1,"a":2},"p":1}', { subscriptions: { 'lab.classify': ['p'] } }), { code: 'JSON_SYNTAX' });
// 7b. duplicate keys inside captured subtree
assert.throws(() => run('{"p":{"a":1,"a":2}}', { subscriptions: { 'lab.classify': ['p'] } }), { code: 'JSON_SYNTAX' });
// 7c. depth limit across unselected + selected boundary
assert.throws(() => run('{"x":[[0]]}', { depth: 2, subscriptions: { 'lab.classify': ['p'] } }), { code: 'JSON_SYNTAX' });
assert.throws(() => run('{"p":[[0]]}', { depth: 2, subscriptions: { 'lab.classify': ['p'] } }), { code: 'JSON_SYNTAX' });
// 7d. byte budget still enforced for full payload
assert.throws(() => run('{"x":"abcdefgh"}', { arguments: 3, subscriptions: { 'lab.classify': ['p'] } }), { code: 'ARG_LIMIT' });
// 7e. malformed unselected string
assert.throws(() => run('{"x":"bad\nline","p":1}', { subscriptions: { 'lab.classify': ['p'] } }), { code: 'JSON_SYNTAX' });
// 7f. top-level non-object rejected with ARG_SHAPE
assert.throws(() => run('[1,2]', { subscriptions: { 'lab.classify': ['0'] } }), { code: 'ARG_SHAPE' });
assert.throws(() => run('"hello"', { subscriptions: { 'lab.classify': [] } }), { code: 'ARG_SHAPE' });
// 7g. trailing content
assert.throws(() => run('{"p":1} junk', { subscriptions: { 'lab.classify': ['p'] } }), { code: 'JSON_SYNTAX' });
// 7h. unpaired surrogate in unselected string split across deltas
assert.throws(() => run(['{"x":"\uD800', '","p":1}'], { subscriptions: { 'lab.classify': ['p'] } }), { code: 'JSON_SYNTAX' });
console.log('7 ok: validation parity');

// 8. cancel and failure deliver no parameters
{
  const events = [];
  const stream = new ToolStream({ subscriptions: { 'lab.classify': ['p'] } }, e => events.push(e));
  const bytes = encode([open(), delta('{"p":1'), { type: 'cancel', id: 'k' }, end]);
  for (let i = 0; i < bytes.length; i++) stream.push(bytes.subarray(i, i + 1));
  stream.finish();
  assert.ok(!events.some(e => e.type === 'commit'));
  assert.ok(events.some(e => e.type === 'cancel'));
  console.log('8 ok: cancel delivers nothing');
}
{
  const stream = new ToolStream({ subscriptions: { 'lab.classify': ['p'] } }, () => {});
  assert.throws(() => {
    const bytes = encode([open(), delta('{"p":'), end]);
    for (let i = 0; i < bytes.length; i++) stream.push(bytes.subarray(i, i + 1));
    stream.finish();
  }, WireError);
  assert.equal(stream.status, 'failed');
  console.log('8b ok: failed stream delivers nothing');
}

// 9. empty object / empty array / nested missing
{
  const events = run('{"o":{},"a":[],"n":null}', {
    subscriptions: { 'lab.classify': ['o.k', 'a.0', 'n.x'] },
  });
  assert.deepEqual(sel(events, 'o.k'), { path: 'o.k', state: 'missing' });
  assert.deepEqual(sel(events, 'a.0'), { path: 'a.0', state: 'missing' });
  assert.deepEqual(sel(events, 'n.x'), { path: 'n.x', state: 'missing' });
  console.log('9 ok: empty containers and null navigation');
}

// 10. number and boolean and string selected scalars
{
  const events = run('{"n":-1.25e3,"t":true,"f":false,"s":""}', {
    subscriptions: { 'lab.classify': ['n', 't', 'f', 's'] },
  });
  assert.equal(sel(events, 'n').value, -1250);
  assert.equal(sel(events, 't').value, true);
  assert.equal(sel(events, 'f').value, false);
  assert.equal(sel(events, 's').value, '');
  console.log('10 ok: scalar kinds');
}

// 11. interleaved selective calls
{
  const events = [];
  const stream = new ToolStream({ subscriptions: { 'lab.classify': ['p'] } }, e => events.push(e));
  const bytes = encode([
    open('a'), open('b'),
    delta('{"p":1,"x":', 'a'),
    delta('{"p":2}', 'b'), commit('b'),
    delta('[1,2,3]}', 'a'), commit('a'),
    end,
  ]);
  for (let i = 0; i < bytes.length; i++) stream.push(bytes.subarray(i, i + 1));
  stream.finish();
  const [cb, ca] = events.filter(e => e.type === 'commit');
  assert.deepEqual(cb.selections, [{ path: 'p', state: 'value', value: 2 }]);
  assert.deepEqual(ca.selections, [{ path: 'p', state: 'value', value: 1 }]);
  console.log('11 ok: interleaved selective calls');
}

// 12. invalid subscription configuration
assert.throws(() => new ToolStream({ subscriptions: { 'bad tool': ['p'] } }, () => {}));
assert.throws(() => new ToolStream({ subscriptions: { 'lab.classify': [''] } }, () => {}));
assert.throws(() => new ToolStream({ subscriptions: { 'lab.classify': [42] } }, () => {}));
assert.throws(() => new ToolStream({ subscriptions: [] }, () => {}));
console.log('12 ok: config validation');

console.log('\nALL SELECTION TESTS PASSED');
