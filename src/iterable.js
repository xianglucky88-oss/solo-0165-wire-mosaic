import { ToolStream } from './stream.js';
export async function consumeTools(chunks, onEvent, options) {
  const stream = new ToolStream(options, onEvent);
  for await (const chunk of chunks) stream.push(chunk);
  stream.finish();
}
