import { callId } from './identifiers.js';
import { toolName } from './tool-name.js';
import { ToolCall } from './tool-state.js';
import { committedArguments } from './commit.js';
import { output, identity } from './events.js';
import { WireError } from './errors.js';
import { DuplicateKeyWatch } from './duplicate-key-watch.js';
import { duplicateKeyWarningEvent } from './warnings.js';
export function dispatch(packet, pending, limits, features = {}) {
  if (packet.type === 'end') {
    const open = pending.ids();
    if (open.length) throw new WireError('OPEN_CALLS', 'Session ended with pending calls', { open });
    return output('end', packet.seq);
  }
  if (!['open', 'delta', 'commit', 'cancel'].includes(packet.type)) throw new WireError('EVENT_TYPE', 'Unknown event type');
  const id = callId(packet.id);
  if (packet.type === 'open') {
    const watch = features.duplicateKeys ? new DuplicateKeyWatch(limits.depth) : null;
    const call = new ToolCall(id, toolName(packet.tool), limits.arguments, watch);
    pending.begin(call);
    return output('open', packet.seq, identity(call));
  }
  const call = pending.get(id);
  if (packet.type === 'delta') {
    // Byte quota is always enforced and counted, even after an early warning.
    call.arguments.add(packet.text);
    if (call.duplicate || !call.watch) return undefined;
    const warning = call.watch.feed(packet.text);
    if (!warning) return undefined;
    // Confirmation is latched: deliver exactly one warning per call and stop
    // retaining the argument text so later pieces cost only byte accounting.
    call.duplicate = warning;
    call.arguments.release();
    call.watch = null;
    return duplicateKeyWarningEvent(packet.seq, call, warning);
  }
  const fields = identity(call);
  if (packet.type === 'commit') {
    if (call.duplicate) {
      // Reproduce the exact commit-time duplicate-key failure the full parser
      // would have raised, including the cursor index; readRecord adds the
      // commit frame location (`byte`/`record`) as usual.
      throw new WireError('JSON_SYNTAX', `Duplicate key ${call.duplicate.key}`, { index: call.duplicate.index });
    }
    fields.arguments = committedArguments(call, limits.depth);
  }
  pending.close(id);
  return output(packet.type, packet.seq, fields);
}
