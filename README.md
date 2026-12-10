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

## 进程间交接

`push()` 每次返回都是一个安全交接点：完整帧均已交付，未交付的字节（可能只有半条记录）仍留在帧缓冲中。`handoff()` 产出可 JSON 序列化的纯对象，新进程用 `ToolStream.resume` 接手后沿用原流的消息次序、结束状态、调用身份与限额；旧流进入 `handed-off`，不能再次投递，已交付事件不会重复。

```js
import { ToolStream } from './src/index.js';

let stream = new ToolStream({ streamId: 'conn-123' }, console.log);
stream.push(chunk);
const handoff = stream.handoff();        // 旧进程退出前持久化/转发该对象
// 新进程：
const resumed = ToolStream.resume(handoff, console.log);
resumed.push(remainingBytes);
resumed.finish();
```

交接资料只包含半帧字节（受 `frame` 限额约束）、绝对字节偏移、序号计数器、结束标志与在途调用（受 `open`/`arguments` 限额约束），体积不随已完成调用的历史参数量累积。故障 `WireError.details` 携带 `streamId` 与原始字节位置，接手进程中的报错仍定位到原流。

## 本地验证

```sh
npm run build
node examples/workflows.js boundaries
node examples/workflows.js interleaved
node examples/workflows.js cancelled
node examples/workflows.js rejection
node examples/workflows.js completion
node examples/workflows.js iterable
node examples/workflows.js handoff
npm test
```

输入契约和验证场景见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。
