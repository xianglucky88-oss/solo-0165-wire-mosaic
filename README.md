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
node examples/workflows.js subscriptions
node examples/workflows.js selectionMemory
```

输入契约和验证场景见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。

## 按工具订阅参数路径

构造 `ToolStream` 时通过 `subscriptions` 选项为工具声明点分路径（数组段用原下标的数字键）。
设置了订阅路径的工具在 `commit` 事件中不再返回完整 `arguments`，改为返回 `selections`：
每条订阅路径给出冻结的 `{ path, state, value }`，`state` 为 `value`（含显式 `null`）或 `missing`。
重叠路径各自可取并共享同一份冻结引用；同一连接上未声明订阅的工具仍交付完整 `arguments`。

```js
const stream = new ToolStream({
  subscriptions: { 'label.lookup': ['user.id', 'tags.0', 'absent'] },
}, console.log);
// commit 事件：
// { type: 'commit', id, tool, selections: [
//   { path: 'user.id', state: 'value', value: 42 },
//   { path: 'tags.0',  state: 'value', value: 'a' },
//   { path: 'absent',  state: 'missing' },
// ] }
```

未选部分以有界状态机流式扫描，不随未选字符串或数组元素增长而增加留存内存；完整参数仍按原协议校验、按全量字节计费，取消或失败的调用不交付任何参数。

