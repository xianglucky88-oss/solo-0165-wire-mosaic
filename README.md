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
node examples/workflows.js duplicate
```

## 重复键早期预警

默认行为不变：重复键仍在 `commit` 时由完整 JSON 解析检出，并按原协议抛出
`JSON_SYNTAX`（错误详情含提交帧的 `byte`/`record` 与键后字符 `index`）。

启用 `duplicateKeyWarnings` 后，接收方会在某个 `delta` 已聚合出同一对象内的
第二个同名键时**立即**收到且仅收到一次冻结的 `duplicate-key` 事件，不必等到
提交。事件中的 `first`/`second`（以及 `ranges`/`occurrences`）是两个键名
JSON 词法记号在**拼接后的参数 UTF-8 字节流**中的 `{ start, end }` 范围
（含两侧引号，`end` 为排他偏移）；键名被切在多条 `delta` 记录中、甚至切在
`\uXXXX` 转义中间都能正确拼接，且与外层 `Uint8Array` 的字节切分方式无关。

```js
const stream = new ToolStream({ duplicateKeyWarnings: true }, (event) => {
  if (event.type === 'duplicate-key') {
    // event: { type:'duplicate-key', seq, id, tool, key,
    //          first:{start,end}, second:{start,end}, ranges:[...], occurrences:[...] }
    console.log(event.key, event.first, event.second);
  }
});
```

也可用 `onWarning` / `onDuplicateKey` 回调（或构造器第三个参数）接收同一
事件；传入预警回调同样会自动启用检测。其余可选开关名（`warnDuplicateKeys`、
`warnings: true`、`{ warnings: { duplicateKeys: true } }` 等）为兼容别名。

预警只作提示，不改变协议：预警过的调用继续接收 `delta` 时，参数仍逐块计入
`arguments` 字节额度（超预算仍报 `ARG_LIMIT`），但该调用随即释放已聚合的
参数文本且不再随余下参数长度保留内存；`commit` 时仍按原协议报告重复键错误，
`cancel` 仍交付取消结果并释放并发额度，其他调用的事件照常交付。

契约的可执行验证见 `node examples/workflows.js duplicate` 与
`node --test test/duplicate-warning.test.js`；预警后内存有界性可用
`node --expose-gc scripts/memory-check.mjs` 复核（64 MiB 后续参数下堆增长
约 0.15 MiB，对照关闭预警时保留全部参数约 64 MiB）。

输入契约和验证场景见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。
