import assert from 'node:assert/strict';
import { SelectiveText } from '../src/selective-parser.js';
import { buildTrie } from '../src/selection-trie.js';
import { committedArguments } from '../src/commit.js';
import { ToolCall } from '../src/tool-state.js';
import { WireError } from '../src/errors.js';

// Full-path reference: emulate the unsubscribed commit pipeline
function fullErrorCode(text, opts = {}) {
  const depth = opts.depth ?? 48;
  const cap = opts.arguments ?? 1 << 20;
  const call = new ToolCall('k', 't.x', cap, depth, null);
  try {
    if (call.arguments.bytes !== undefined && Buffer.byteLength(text) > cap) {
      throw new WireError('ARG_LIMIT', 'budget');
    }
    call.arguments.add(text);
    committedArguments(call, depth);
    return null;
  } catch (e) { return e.code; }
}

function selectiveErrorCode(text, paths, opts = {}) {
  const depth = opts.depth ?? 48;
  const cap = opts.arguments ?? 1 << 20;
  const call = new ToolCall('k', 't.x', cap, depth, buildTrie(paths));
  try {
    // feed char by char to maximize split coverage
    for (const ch of text) call.arguments.add(ch);
    committedArguments(call, depth);
    return null;
  } catch (e) { return e.code; }
}

const cases = [
  ['{"a":1,"a":2}', [['b']]],            // duplicate key unselected
  ['{"p":{"a":1,"a":2}}', [['p']]],      // duplicate key captured
  ['{"x":[[0]]}', [['p']], { depth: 2 }],// depth unselected
  ['{"p":[[0]]}', [['p']], { depth: 2 }],// depth captured
  ['{"a":01}', [['a']]],                 // leading zero captured
  ['{"x":01}', [['p']]],                 // leading zero unselected
  ['{"a":1,}', [['a']]],                 // trailing comma object
  ['{"a":[1,]}', [['a']]],               // trailing comma array
  ['{"a":}', [['a']]],                   // missing value
  ['{"a":"x\n"}', [['a']]],              // control char in captured string
  ['{"x":"x\n","p":1}', [['p']]],        // control char in unselected string
  ['[1,2]', [['0']]],                    // root array
  ['"hello"', []],                       // root string
  ['123', []],                           // root number
  ['true', []],                          // root literal
  ['{"a":1} trailing', [['a']]],         // trailing content
  ['{"a":tru}', [['a']]],                // bad literal
  ['{"a":1.2.3}', [['a']]],              // bad number
  ['{"a":[]}', [['a', '0']]],            // empty array index missing (valid, no error)
  ['{}', []],                            // empty object valid
  ['{"a":{}}', [['a', 'k']]],            // deep missing valid
];

let mismatches = 0;
for (const [text, paths, opts] of cases) {
  const full = fullErrorCode(text, opts);
  const sel = selectiveErrorCode(text, paths, opts);
  const mark = full === sel ? 'ok ' : 'DIFF';
  if (full !== sel) mismatches++;
  console.log(`${mark} ${JSON.stringify(text).padEnd(28)} full=${full ?? 'OK'} selective=${sel ?? 'OK'}`);
}
assert.equal(mismatches, 0, `${mismatches} error-code mismatches`);

// Byte budget: identical ARG_LIMIT behavior, accounting happens on the full unselected payload too
const big = '{"x":"' + 'z'.repeat(1000) + '","p":1}';
assert.equal(selectiveErrorCode(big, [['p']], { arguments: 50 }), 'ARG_LIMIT');
assert.equal(fullErrorCode(big, { arguments: 50 }), 'ARG_LIMIT');
console.log('\nARG_LIMIT parity confirmed (full payload billed even when unselected)');

// Delta split cannot change the error code
const tricky = '{"x":{"a":1,"a":2},"p":[1,2,3]}';
const splitCodes = new Set();
for (const chunk of [1, 2, 3, 5, 100]) {
  const p = new SelectiveText(buildTrie([['p', '0']]), 48, 1 << 20);
  try {
    for (let i = 0; i < tricky.length; i += chunk) p.add(tricky.slice(i, i + chunk));
    p.finalize();
    splitCodes.add('OK');
  } catch (e) { splitCodes.add(e.code); }
}
assert.deepEqual([...splitCodes], ['JSON_SYNTAX']);
console.log('Split-invariant error code confirmed');

console.log('\nERROR PARITY PASSED');
