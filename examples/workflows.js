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
};
console.log(JSON.stringify(await demos[process.argv[2]]()));
