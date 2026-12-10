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
  handoff() {
    // 两条交错调用，其中一条携带跨帧 Unicode 半截参数；在任意字节边界交接。
    const bytes = encode([
      open('a'), open('b'),
      delta('{"city":"广州', 'a'),
      delta('{}', 'b'), commit('b'),
      delta('🧪"}', 'a'), commit('a'),
      end,
    ]);
    const events = [];
    let stream = new ToolStream({ streamId: 'wire-4271', calls: 8, open: 4 }, e => events.push(e));
    const sizes = [3, 1, 4, 2]; // 任意切分，交接点常落在半条记录中间
    const checkpoints = [];
    for (let at = 0, j = 0; at < bytes.length; j++) {
      const size = sizes[j % sizes.length];
      stream.push(bytes.subarray(at, at + size));
      at += size;
      // 模拟进程退出：把会话资料序列化给新进程，旧流此后不可再用。
      const handoff = JSON.parse(JSON.stringify(stream.handoff()));
      checkpoints.push(Buffer.byteLength(JSON.stringify(handoff)));
      assert.equal(stream.status, 'handed-off');
      assert.throws(() => stream.push(bytes.subarray(0, 1)), { code: 'STREAM_STATE' });
      stream = ToolStream.resume(handoff, e => events.push(e));
      assert.equal(stream.streamId, 'wire-4271'); // 调用身份沿用原流
    }
    stream.finish();
    // 消息次序与单进程解码完全一致，已交付事件没有重复。
    assert.deepEqual(events, read(bytes, [1]));
    const commits = events.filter(e => e.type === 'commit');
    assert.deepEqual(commits.map(e => e.id), ['b', 'a']);
    assert.equal(commits.find(e => e.id === 'a').arguments.city, '广州🧪');
    // 交接资料体积有界：完成大量调用后也不随历史参数量增长。
    const long = encode([
      ...Array.from({ length: 200 }, (_, i) => [
        open(`c${i}`), delta('{"big":"' + 'x'.repeat(400) + '"}', `c${i}`), commit(`c${i}`),
      ]).flat(),
      end,
    ]);
    let s2 = new ToolStream({ calls: 512, open: 2 }, () => {});
    let firstSize = 0;
    let lastSize = 0;
    for (let at = 0, n = 0; at < long.length; n++) {
      const size = 17;
      s2.push(long.subarray(at, at + size));
      at += size;
      const h = JSON.parse(JSON.stringify(s2.handoff()));
      const packed = Buffer.byteLength(JSON.stringify(h));
      if (n === 0) firstSize = packed;
      lastSize = packed;
      s2 = ToolStream.resume(h, () => {});
    }
    s2.finish();
    assert.ok(lastSize <= firstSize * 2, `handoff grew: ${firstSize} -> ${lastSize}`);
    return { events: events.length, checkpoints: checkpoints.length, bounded: [firstSize, lastSize] };
  },
};
console.log(JSON.stringify(await demos[process.argv[2]]()));
