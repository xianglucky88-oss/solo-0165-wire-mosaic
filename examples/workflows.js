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
function splitAt(text, cuts) {
  const points = [...new Set([0, ...cuts, text.length])].sort((a, b) => a - b);
  return points.slice(0, -1).map((p, i) => text.slice(p, points[i + 1])).filter(Boolean);
}
function runCollect(bytes, sizes, options) {
  const events = [];
  const warningCallbacks = [];
  const stream = new ToolStream(options, event => events.push(event), warning => warningCallbacks.push(warning));
  let error = null;
  try {
    for (let at = 0, j = 0; at < bytes.length; j++) {
      const size = sizes[j % sizes.length];
      stream.push(bytes.subarray(at, at + size));
      at += size;
    }
    stream.finish();
  } catch (e) { error = e; }
  return { events, warningCallbacks, error, status: stream.status };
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
  duplicate() {
    // 重复键预警：第二个键用 Unicode 转义拼写，且键名被切在多条 delta 记录里。
    const arg = '{"name":"α","n":1,"\\u006eame":"β","ok":true}';
    const t2 = arg.indexOf('"\\u006eame"');
    const pieces = splitAt(arg, [t2 + 1, t2 + 3, t2 + 7, t2 + 9]);
    assert.equal(pieces.join(''), arg);
    const bytes = encode([open(), ...pieces.map(text => delta(text)), commit(), end]);
    const expected = {
      key: 'name',
      first: { start: 1, end: 7 },
      second: { start: Buffer.byteLength(arg.slice(0, t2)), end: Buffer.byteLength(arg.slice(0, t2 + 11)) },
      index: t2 + 11,
    };
    assert.deepEqual(expected.second, { start: 19, end: 30 });

    const runs = [];
    for (const sizes of [[1], [7, 49, 3], [10000]]) {
      const r = runCollect(bytes, sizes, { duplicateKeyWarnings: true });
      const warnings = r.events.filter(e => e.type === 'duplicate-key');
      assert.equal(warnings.length, 1, `exactly one warning under ${sizes}`);
      assert.equal(r.warningCallbacks.length, 1);
      const w = warnings[0];
      assert.equal(w.key, expected.key);
      assert.deepEqual(w.first, expected.first);
      assert.deepEqual(w.second, expected.second);
      assert.equal(w.seq, pieces.length);
      assert.equal(r.error.code, 'JSON_SYNTAX');
      assert.equal(r.error.message, `Duplicate key ${expected.key}`);
      assert.equal(r.error.details.index, expected.index);
      assert.equal(r.status, 'failed');
      runs.push({ sizes, warning: w, errorDetails: r.error.details });
    }
    // 不同字节切分下预警内容完全一致。
    const shapes = new Set(runs.map(r => JSON.stringify({
      type: r.warning.type, seq: r.warning.seq, key: r.warning.key,
      first: r.warning.first, second: r.warning.second,
    })));
    assert.equal(shapes.size, 1);

    // 预警开启与否，提交错误按原协议逐字段一致（位置仍指向提交记录帧）。
    const off = runCollect(bytes, [1], {});
    const on = runCollect(bytes, [1], { duplicateKeyWarnings: true });
    assert.equal(off.error.code, on.error.code);
    assert.equal(off.error.message, on.error.message);
    assert.deepEqual(off.error.details, on.error.details);

    // 预警不中断会话：交错的另一调用先成功提交，预警调用仍在提交时按原协议失败。
    const interleaved = encode([
      open('a'), delta('{"a":1,"a":2}', 'a'),
      open('b'), delta('{"ok":true}', 'b'), commit('b'),
      commit('a'), end,
    ]);
    const ie = [];
    let iError = null;
    const iStream = new ToolStream({ duplicateKeyWarnings: true }, e => ie.push(e));
    try { iStream.push(interleaved); iStream.finish(); } catch (e) { iError = e; }
    assert.deepEqual(ie.map(e => `${e.type}:${e.id ?? ''}`), ['open:a', 'duplicate-key:a', 'open:b', 'commit:b']);
    assert.equal(ie.find(e => e.type === 'commit' && e.id === 'b').arguments.ok, true);
    assert.equal(iError.code, 'JSON_SYNTAX');
    assert.equal(iError.details.record, 5);

    // 预警后的调用可以取消：取消结果照常交付，单并发额度释放给下一调用。
    const cancelled = encode([
      open('k'),
      delta('{"a":1,"a":2,"pad":"' + 'x'.repeat(128) + '"}', 'k'),
      { type: 'cancel', id: 'k' },
      open('s'), delta('{}', 's'), commit('s'), end,
    ]);
    const ce = [];
    let cError = null;
    const cStream = new ToolStream({ open: 1, arguments: 4096, duplicateKeyWarnings: true }, e => ce.push(e));
    try { cStream.push(cancelled); cStream.finish(); } catch (e) { cError = e; }
    assert.equal(cError, null);
    assert.deepEqual(ce.map(e => e.type), ['open', 'duplicate-key', 'cancel', 'open', 'commit', 'end']);
    assert.equal(ce.find(e => e.type === 'commit' && e.id === 's').arguments !== undefined, true);

    return {
      scenario: 'duplicate-warning',
      warning: runs[0].warning,
      commitError: { code: 'JSON_SYNTAX', details: runs[0].errorDetails },
      chunkSplits: runs.map(r => r.sizes.join('/')),
      consistentAcrossSplits: true,
      commitErrorParity: true,
      interleavedOtherCallDelivered: true,
      cancelReleasesQuota: true,
    };
  },
};
demos['duplicate-warning'] = demos.duplicate;
console.log(JSON.stringify(await demos[process.argv[2]]()));
