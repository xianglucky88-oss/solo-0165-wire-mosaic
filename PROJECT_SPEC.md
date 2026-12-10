# Wire Mosaic 产品说明

任意字节切分后首先恢复记录边界，再推进会话内独立调用和参数文本，只有完整且合规的调用结果才交付给订阅方。

## 输入及运行契约

- ToolStream 接收任意切分的 Uint8Array；NDJSON 协议帧以 LF 结束，外层由 v: 1、从 0 递增的 seq 与 type 组成。
- open 绑定 id 和 tool，delta 追加字符串 text，commit 要求完整 JSON 对象，cancel 丢弃未完成参数。end 要求活动调用已全部结束。
- 读入记录时先按字节切帧，再做严格 UTF-8 和 JSON 解码；提交参数时核对转义、深度、重复键及参数字节预算。
- 回调获得冻结事件；delta 暂存，成功的 commit 发布不可变 arguments。验证失败后流进入 failed；此前交付的事件保持有效。
- 可选开启重复键预警（`duplicateKeyWarnings`）：增量扫描同一调用拼接后的参数文本，在同一对象确认重复键的当下经回调投递一次 `duplicate-key` 冻结事件，携带两个键名词法记号在参数 UTF-8 字节流中的 `{start,end}` 范围（含引号、end 排他），跨任意多条 delta 与外层字节切分保持一致。预警后该调用停止保留参数文本，在途内存与余下参数长度无关，但字节额度继续累计；其 commit 仍按原协议报重复键错误，cancel 仍按原协议交付，其他调用不受影响。

## 公开接口

`ToolStream`, `consumeTools`, `WireError`

## 运行场景

### 跨字节读取 Unicode 参数

逐字节输入 JSON 记录，接着校验多字节参数与嵌套值。三种切分生成相同调用事件且保留原 Unicode。序列错位或 UTF-8 截断时拒绝交付。

`node examples/workflows.js boundaries`

### 交错调用与分别提交

并行打开两个调用，接着按独立 ID 收齐并提交。较晚打开的调用可以更早提交。会话结束前仍有活动调用即失败。

`node examples/workflows.js interleaved`

### 取消释放在途额度

取消尚未提交的调用，接着用同一并发额度接纳下一调用。只提交下一调用。取消的半截对象无法成为成功输出。

`node examples/workflows.js cancelled`

### 实参结构与预算检查

聚合单个调用的增量，接着检查键唯一性、深度和参数字节数。合法对象完成后才发布。重复键、过深对象和超预算分别触发错误。

`node examples/workflows.js rejection`

### 区分结束故障类型

读取到流尾，接着核对帧完整性、序号和会话状态。合法 end 之后正常完成。开放调用、截断帧、编码错误和跳号有不同错误码。

`node examples/workflows.js completion`

### 从可迭代来源消费

逐块拉取来源，接着交付协议事件并完成会话。最后事件为 end。不完整会话由相同会话规则拒绝。

`node examples/workflows.js iterable`

### 重复键早期预警与字节范围

开启 `duplicateKeyWarnings` 后，长调用仍在分段发送参数时即可在重复键确认的当刻收到一次 `duplicate-key` 提示；事件给出两个键名在拼接参数流中的 UTF-8 字节范围，第二个键名可被切在多条 delta 记录（含 Unicode 转义中间）。三种外层字节切分生成完全相同的预警；预警只投递一次，预警后继续发送的参数不再按长度占用在途内存但仍计入字节额度。预警调用的 commit 错误与未开启预警时逐字段一致（仍指向提交帧与键后索引），cancel 正常交付并释放额度，交错的其他调用照常提交。

`node examples/workflows.js duplicate`

契约测试：`node --test test/duplicate-warning.test.js`。
