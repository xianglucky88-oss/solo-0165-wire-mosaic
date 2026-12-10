# Wire Mosaic 产品说明

任意字节切分后首先恢复记录边界，再推进会话内独立调用和参数文本，只有完整且合规的调用结果才交付给订阅方。

## 输入及运行契约

- ToolStream 接收任意切分的 Uint8Array；NDJSON 协议帧以 LF 结束，外层由 v: 1、从 0 递增的 seq 与 type 组成。
- open 绑定 id 和 tool，delta 追加字符串 text，commit 要求完整 JSON 对象，cancel 丢弃未完成参数。end 要求活动调用已全部结束。
- 读入记录时先按字节切帧，再做严格 UTF-8 和 JSON 解码；提交参数时核对转义、深度、重复键及参数字节预算。
- 回调获得冻结事件；delta 暂存，成功的 commit 发布不可变 arguments。验证失败后流进入 failed；此前交付的事件保持有效。
- 每次 push 返回后可调用 handoff 取得纯对象会话资料，交由另一进程以 ToolStream.resume 接手；资料中的半帧字节、字节偏移、序号、结束标志、在途调用与限额足以无重放续接，体积不随已完成调用的历史参数量累积。
- 交接后旧流进入 handed-off 并拒绝再次 push；新流沿用 streamId，WireError.details 始终携带 streamId 与原流绝对字节位置。

## 公开接口

`ToolStream`（含 `handoff`、静态 `resume`、`streamId`）, `consumeTools`, `WireError`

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

### 半条记录上的进程交接

在任意字节切分点交接会话，包括落在多字节 UTF-8 字符和半条 NDJSON 记录中间的情形。接手进程产出与单进程解码完全一致且不重复的事件，沿用原 streamId、序号、在途调用与限额；交接资料在完成大量调用后体积保持有界。

`node examples/workflows.js handoff`
