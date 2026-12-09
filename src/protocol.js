import { callId } from './identifiers.js';
import { toolName } from './tool-name.js';
import { ToolCall } from './tool-state.js';
import { committedArguments } from './commit.js';
import { output, identity } from './events.js';
import { WireError } from './errors.js';
export function dispatch(packet, pending, limits) {
  if (packet.type === 'end') {
    const open = pending.ids();
    if (open.length) throw new WireError('OPEN_CALLS', 'Session ended with pending calls', { open });
    return output('end', packet.seq);
  }
  if (!['open', 'delta', 'commit', 'cancel'].includes(packet.type)) throw new WireError('EVENT_TYPE', 'Unknown event type');
  const id = callId(packet.id);
  if (packet.type === 'open') {
    const call = new ToolCall(id, toolName(packet.tool), limits.arguments);
    pending.begin(call);
    return output('open', packet.seq, identity(call));
  }
  const call = pending.get(id);
  if (packet.type === 'delta') {
    call.arguments.add(packet.text);
    return undefined;
  }
  const fields = identity(call);
  if (packet.type === 'commit') fields.arguments = committedArguments(call, limits.depth);
  pending.close(id);
  return output(packet.type, packet.seq, fields);
}
