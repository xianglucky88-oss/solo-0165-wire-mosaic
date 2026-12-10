import assert from 'node:assert/strict';
import { SelectiveText } from '../src/selective-parser.js';
import { buildTrie } from '../src/selection-trie.js';
import { parseDocument } from '../src/json-document.js';
import { WireError } from '../src/errors.js';

// Reference: full parse, then walk path
function reference(fullText, paths) {
  const doc = parseDocument(fullText, 48);
  return paths.map(path => {
    let v = doc;
    for (const seg of path) {
      if (v === null || typeof v !== 'object' || !(seg in v)) return { path: path.join('.'), state: 'missing' };
      v = v[seg];
    }
    return { path: path.join('.'), state: 'value', value: v };
  });
}

const randomValue = (depth, rng) => {
  if (depth <= 0 || rng() < 0.3) {
    const pick = rng();
    if (pick < 0.25) return null;
    if (pick < 0.45) return rng() < 0.5;
    if (pick < 0.65) return Math.floor(rng() * 1000) - 500;
    if (pick < 0.8) return 'str-' + Math.floor(rng() * 100);
    return 'unicode 汉🧪\\n\\"x\\"';
  }
  if (rng() < 0.45) {
    const arr = [];
    const len = Math.floor(rng() * 5);
    for (let i = 0; i < len; i++) arr.push(randomValue(depth - 1, rng));
    return arr;
  }
  const obj = {};
  const keys = ['a', 'b', 'c', 'k', 'picked', 'nested'];
  const len = Math.floor(rng() * 4) + 1;
  for (let i = 0; i < len; i++) obj[keys[Math.floor(rng() * keys.length)] + i] = randomValue(depth - 1, rng);
  return obj;
};

// mulberry32 rng
const rng = seed => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const collectPaths = (v, prefix, out) => {
  if (out.length > 12) return;
  if (v === null || typeof v !== 'object') { if (prefix.length) out.push(prefix); return; }
  if (Array.isArray(v)) {
    if (!prefix.length) return;
    out.push(prefix);
    v.forEach((child, i) => collectPaths(child, [...prefix, String(i)], out));
  } else {
    if (prefix.length) out.push(prefix);
    for (const [k, child] of Object.entries(v)) collectPaths(child, [...prefix, k], out);
  }
};

let trials = 0;
for (let seed = 1; seed <= 1500; seed++) {
  const rand = rng(seed);
  // top level must always be a JSON object per the commit contract
  const doc = {};
  const keys = ['a', 'b', 'c', 'k', 'picked', 'nested'];
  const len = Math.floor(rand() * 4) + 1;
  for (let i = 0; i < len; i++) doc[keys[Math.floor(rand() * keys.length)] + i] = randomValue(4, rand);
  const text = JSON.stringify(doc);
  const allPaths = [];
  collectPaths(doc, [], allPaths);
  // pick a random subset of paths + maybe duplicates / overlaps
  const chosen = allPaths.filter(() => rand() < 0.5).slice(0, 8);
  if (!chosen.length) chosen.push(allPaths[0] ?? ['a0']);
  if (allPaths.length > 1 && rand() < 0.3) {
    const deep = allPaths[Math.floor(rand() * allPaths.length)];
    chosen.push(deep.slice(0, Math.max(1, deep.length - 1)));
  }
  const plan = buildTrie(chosen);
  const expected = reference(text, chosen);
  const norm = list => [...list].sort((a, b) => a.path.localeCompare(b.path));
  // feed with random chunk sizes
  for (const chunkBase of [1, 2, 3, 7, 64]) {
    const p = new SelectiveText(buildTrie(chosen), 48, 1 << 28);
    let at = 0;
    while (at < text.length) {
      const size = chunkBase === 64 ? 1 + Math.floor(rand() * 64) : chunkBase;
      p.add(text.slice(at, at + size));
      at += size;
    }
    const got = p.finalize();
    assert.deepEqual(norm(got), norm(expected), `seed=${seed} chunk=${chunkBase} text=${text}`);
    trials++;
  }
}
console.log(`differential fuzz: ${trials} trials matched reference implementation`);

// Error parity fuzz: truncated/invalid documents must throw, never silently succeed
const bad = ['{"a":', '{"a":1', '[1,2]', '123', '"x"', '{"a":1,}', '{"a" 1}', '{"a":tru}', '{"a":01}', '{,}', '{"a":[1,]}', '{"a":[1,,2]}', '{"a":}', '{"a":"unterminated}', '{"a":tru e}', '{"a":1.}', '{"a":.5}', '{"a":1e}', '{"a":[}', '{"a":{]', '}{', '{"a":1} ', '{"a":1}\n{}', '{"a"::1}', '{"a":1 "b":2}', '[', '{', '{"a":[', '{"a":{"b":'];
for (const text of bad) {
  for (const paths of [[['a']], [['x']], []]) {
    const p = new SelectiveText(buildTrie(paths), 48, 1 << 20);
    assert.throws(() => { for (const ch of text) p.add(ch); p.finalize(); }, WireError, `should reject ${text}`);
  }
}
console.log('error parity fuzz: malformed documents rejected');
console.log('\nFUZZ PASSED');
