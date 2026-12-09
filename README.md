# Wire Mosaic

模型工具事件的 UTF-8 串流协议解码库。使用 Node.js 20 或更新版本，依赖随 Node.js 提供。

## 快速开始

```js
import { ToolStream } from './src/index.js';

const records = [
  { type: 'open', id: 'x', tool: 'label.lookup' },
  { type: 'delta', id: 'x', text: '{"tag":"样本"}' },
  { type: 'commit', id: 'x' },
  { type: 'end' },
];
const stream = new ToolStream({}, console.log);
const bytes = records.map((record, seq) => JSON.stringify({ v: 1, seq, ...record }));
stream.push(Buffer.from(bytes.join('\n') + '\n'));
stream.finish();
```

## 本地验证

```sh
npm run build
node examples/workflows.js boundaries
node examples/workflows.js interleaved
node examples/workflows.js cancelled
node examples/workflows.js rejection
node examples/workflows.js completion
node examples/workflows.js iterable
```

输入契约和验证场景见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。
