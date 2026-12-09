export function output(type, seq, fields = {}) { return Object.freeze({ type, seq, ...fields }); }
export function identity(call) { return { id: call.id, tool: call.name }; }
