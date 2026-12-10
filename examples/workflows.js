import assert from 'node:assert/strict';
import { ToolStream, consumeTools } from '../src/index.js';
const encode = packets => Buffer.from(packets.map((p, seq) => JSON.stringify({ v: 1, seq, ...p }) + '\n').join(''));
const open = (id = 'k') => ({ type:'open', id, tool:'lab.classify' });
const delta = (text, id = 'k') => ({ type:'delta', id, text });
const commit = (id = 'k') => ({ type:'commit', id });
const end = { type:'end' };
function read(bytes, sizes, opts) {
  const events = [];
  const stream = new ToolStream(opts, event => events.push(event));
  for (let at = 0, j = 0; at < bytes.length; j++) {
    const size = sizes[j % sizes.length];
    stream.push(bytes.subarray(at, at + size));
    at += size;
  }
  stream.finish();
  return events;
}
const demos = {
  boundaries() {
    const bytes = encode([open(), delta('{"key":"汉'), delta('🧪\\n","array":[true,null,2]}'), commit(), end]);
    const one = read(bytes,[1]);
    assert.deepEqual(one, read(bytes,[7,49,3]));
    assert.deepEqual(one, read(bytes,[10000]));
    assert.equal(one[1].arguments.key, '汉🧪\n');
    return one;
  },
  interleaved() {
    const out = read(encode([open('a'),open('b'),delta('{"mode":', 'a'),delta('{}','b'),commit('b'),delta('7}','a'),commit('a'),end]),[5]);
    assert.deepEqual(out.filter(e=>e.type==='commit').map(e=>e.id),['b','a']);
    return out;
  },
  cancelled() {
    const out = read(encode([open(),delta('{'),{type:'cancel',id:'k'},open('s'),delta('{}','s'),commit('s'),end]),[4],{open:1});
    assert.equal(out.filter(e=>e.type==='commit').length,1);
    return out;
  },
  rejection() {
    assert.throws(()=>read(encode([open(),delta('{"x":1,"\\u0078":2}'),commit(),end]),[2]),{code:'JSON_SYNTAX'});
    assert.throws(()=>read(encode([open(),delta('{"x":[[0]]}'),commit(),end]),[2],{depth:2}),{code:'JSON_SYNTAX'});
    assert.throws(()=>read(encode([open(),delta('{}'),commit(),end]),[1],{arguments:1}),{code:'ARG_LIMIT'});
    return 'duplicates, depth and byte budget rejected';
  },
  completion() {
    assert.throws(()=>read(encode([open(),end]),[1]),{code:'OPEN_CALLS'});
    assert.throws(()=>read(encode([end]).subarray(0,-1),[3]),{code:'TRUNCATED_FRAME'});
    assert.throws(()=>read(Buffer.from([0xF0, 10]),[1]),{code:'INVALID_UTF8'});
    assert.throws(()=>read(encode([{...end, seq:1}]),[1]),{code:'SEQUENCE'});
    return 'termination failures distinguished';
  },
  async iterable() {
    const out=[];
    await consumeTools([encode([open(),delta('{}'),commit(),end])],event=>out.push(event));
    assert.equal(out.at(-1).type,'end');
    return out;
  },
  subscriptions() {
    const opts = { subscriptions: { 'lab.classify': ['picked.id', 'picked.meta', 'skip.deep', 'gone'] } };
    const payload = '{"picked":{"id":7,"meta":"ok"},"skip":{"deep":"ignored","blob":"x"},"note":null}';
    const out = read(encode([open(), ...payload.match(/[\s\S]{1,3}/g).map(t => delta(t)), commit(), end]), [1], opts);
    const c = out.find(e => e.type === 'commit');
    assert.equal(c.arguments, undefined);
    assert.deepEqual(c.selections, [
      { path: 'picked.id', state: 'value', value: 7 },
      { path: 'picked.meta', state: 'value', value: 'ok' },
      { path: 'skip.deep', state: 'value', value: 'ignored' },
      { path: 'gone', state: 'missing' },
    ]);
    assert.ok(Object.isFrozen(c.selections[0]) && Object.isFrozen(c.selections[0].value));
    // a tool without subscriptions still receives full arguments on the same connection
    const full = read(encode([
      { type: 'open', id: 'q', tool: 'other.tool' }, delta('{"a":1}', 'q'), { type: 'commit', id: 'q' }, end,
    ]), [4], opts);
    assert.equal(full.find(e => e.type === 'commit').selections, undefined);
    assert.equal(full.find(e => e.type === 'commit').arguments.a, 1);
    return out;
  },
  selectionMemory() {
    const opts = { subscriptions: { 'lab.classify': ['picked.id'] }, arguments: 1 << 28 };
    const feed = count => {
      const events = [];
      const stream = new ToolStream(opts, event => events.push(event));
      const text = JSON.stringify({ picked: { id: 9 }, items: Array.from({ length: count }, (_, i) => ({ i, tag: 'bounded-xx' })) });
      const packets = [open()];
      for (let i = 0; i < text.length; i += 2048) packets.push(delta(text.slice(i, i + 2048)));
      packets.push(commit(), end);
      const bytes = encode(packets);
      for (let i = 0; i < bytes.length; i += 512) stream.push(bytes.subarray(i, i + 512));
      stream.finish();
      return events.find(e => e.type === 'commit').selections;
    };
    const small = feed(100);
    const large = feed(200000);
    assert.deepEqual(small, large);
    assert.deepEqual(large, [{ path: 'picked.id', state: 'value', value: 9 }]);
    return 'selected result identical while unselected array grew 2000x';
  },
};
console.log(JSON.stringify(await demos[process.argv[2]]()));
