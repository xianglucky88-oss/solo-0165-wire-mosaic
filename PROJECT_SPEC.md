# Wire Mosaic 产品说明

任意字节切分后首先恢复记录边界，再推进会话内独立调用和参数文本，只有完整且合规的调用结果才交付给订阅方。

## 输入及运行契约

- ToolStream 接收任意切分的 Uint8Array；NDJSON 协议帧以 LF 结束，外层由 v: 1、从 0 递增的 seq 与 type 组成。
- open 绑定 id 和 tool，delta 追加字符串 text，commit 要求完整 JSON 对象，cancel 丢弃未完成参数。end 要求活动调用已全部结束。
- 读入记录时先按字节切帧，再做严格 UTF-8 和 JSON 解码；提交参数时核对转义、深度、重复键及参数字节预算。
- 回调获得冻结事件；delta 暂存，成功的 commit 发布不可变 arguments。验证失败后流进入 failed；此前交付的事件保持有效。
- 同一条推理连接可交错承载多路工具会话：记录在信封前部携带 `session` 归属标识（兼容 `sessionId`/`sid`/`route`/`routeId`/`channel`/`lane` 别名），接收器在收齐正文前即从帧前缀恢复归属，且该恢复与字节切分无关。
- 每路会话独立推进：各自维护序号与调用生命周期，调用 id 命名空间按路隔离（不同路可复用同一 id）。所有路共同使用调用方给定的 `arguments` 在途参数字节额度；字节在 delta 聚合时预留，在 commit、cancel 或该路失败拆除时释放。
- 归属明确的记录即使触发帧长或参数额度上限，也只终结所属路：该路在途调用与额度被释放，接收器按连接顺序向回调交付冻结的 `{ type:'error', session, code, message, byte, record, ... }` 故障事件（`byte` 为原流绝对字节位置、`record` 为连接帧序号），连接与其余路继续推进并可正常 finish。
- 始终无法确定归属的坏记录（缺少有效 session、session 非法、或帧前缀不足以恢复归属）按连接故障处理：以 WireError 抛出且 ToolStream 进入 failed，后续 push 得到 STREAM_STATE。
- 无 session 标识的记录继续走单一默认会话，保持既有协议的全部事件形状与错误语义；连接上事件与故障的顺序只由帧序决定，不随字节切分方式改变。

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

### 多路会话交错与故障隔离

同一连接交错两路以上带 `session` 的工具会话，各路按自己的序号与 ID 独立打开、增量、提交，较晚打开的路可以更早提交；各路共享 `arguments` 在途参数额度。一路因参数超额度或归属明确的超长记录失败时，只收到该路的冻结故障事件（含原流 byte/record 位置），其额度释放后其余路继续交付；无法确定归属的坏记录作为连接故障抛出。任意字节切分下事件与故障顺序一致。

`node examples/workflows.js multiplex`

`node --test`
