// Verifies the post-warning in-flight memory invariant:
// after a duplicate-key warning, a long remaining parameter tail must not be
// retained by the warned call, while byte accounting still runs.
//
// Run: node --expose-gc scripts/memory-check.mjs
import { ToolStream } from '../src/index.js';

const encodeRecord = (packet, seq) => Buffer.from(JSON.stringify({ v: 1, seq, ...packet }) + '\n');

function gcHeap() {
  if (global.gc) global.gc();
  return process.memoryUsage().heapUsed;
}

function scenario({ warnings, tailRecords, pieceBytes }) {
  const events = [];
  const stream = new ToolStream({
    frame: 1024 * 1024,
    arguments: 512 * 1024 * 1024,
    duplicateKeyWarnings: warnings,
  }, (event) => events.push(event));

  let seq = 0;
  const push = (packet) => stream.push(encodeRecord(packet, seq++));

  push({ type: 'open', id: 'big', tool: 'lab.classify' });
  // Early delta that already contains the confirmed duplicate pair.
  push({ type: 'delta', id: 'big', text: '{"a":1,"a":2' });
  const heapAfterWarning = gcHeap();

  // Long tail AFTER the warning: many parameter records, each a large piece.
  const piece = 'z'.repeat(pieceBytes);
  for (let i = 0; i < tailRecords; i += 1) {
    push({ type: 'delta', id: 'big', text: piece });
  }
  const heapAfterTail = gcHeap();

  let commitError = null;
  try { push({ type: 'commit', id: 'big' }); } catch (error) { commitError = error; }

  return {
    heapAfterWarning,
    heapAfterTail,
    growth: heapAfterTail - heapAfterWarning,
    tailBytes: tailRecords * pieceBytes,
    warningCount: events.filter((event) => event.type === 'duplicate-key').length,
    commitCode: commitError?.code,
  };
}

const TAIL_RECORDS = 2048;
const PIECE = 32 * 1024; // 32 KiB per record -> 64 MiB of post-warning parameters
const MiB = 1024 * 1024;

const on = scenario({ warnings: true, tailRecords: TAIL_RECORDS, pieceBytes: PIECE });
const off = scenario({ warnings: false, tailRecords: TAIL_RECORDS, pieceBytes: PIECE });

console.log('WARNINGS ON ', on);
console.log('WARNINGS OFF', off);
console.log(`ON  post-warning heap growth: ${(on.growth / MiB).toFixed(2)} MiB for ${on.tailBytes / MiB} MiB tail`);
console.log(`OFF post-warning heap growth: ${(off.growth / MiB).toFixed(2)} MiB (retains all parts)`);

if (on.warningCount !== 1) throw new Error('expected exactly one warning');
if (on.commitCode !== 'JSON_SYNTAX') throw new Error(`expected duplicate commit error, got ${on.commitCode}`);
if (on.growth > 8 * MiB) throw new Error(`memory grew ${on.growth} bytes after warning; the tail is retained`);
if (off.growth < 32 * MiB) throw new Error(`control did not show retained tail (growth ${off.growth}); measurement invalid`);
console.log('MEMORY INVARIANT VERIFIED');
