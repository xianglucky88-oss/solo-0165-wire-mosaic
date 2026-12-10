# Wire Mosaic 产品说明

任意字节切分后首先恢复记录边界，再推进会话内独立调用和参数文本，只有完整且合规的调用结果才交付给订阅方。

## 输入及运行契约

- ToolStream 接收任意切分的 Uint8Array；NDJSON 协议帧以 LF 结束，外层由 v: 1、从 0 递增的 seq 与 type 组成。
- open 绑定 id 和 tool，delta 追加字符串 text，commit 要求完整 JSON 对象，cancel 丢弃未完成参数。end 要求活动调用已全部结束。
- 读入记录时先按字节切帧，再做严格 UTF-8 和 JSON 解码；提交参数时核对转义、深度、重复键及参数字节预算。
- 回调获得冻结事件；delta 暂存，成功的 commit 发布不可变 arguments。验证失败后流进入 failed；此前交付的事件保持有效。

## 参数路径订阅

- 构造选项 `subscriptions` 以工具名为键，值为点分路径字符串或其数组；数组段写作原下标的数字键，空段与非法工具名拒绝。
- 设置订阅的工具在 commit 事件交付 `selections` 而非 `arguments`：每条路径一项冻结结果 `{ path, state, value }`，`state` 取 `value`（显式 `null` 仍可辨认）或 `missing`（父级非对象/容器缺键/下标越界）。
- 重叠订阅路径各自可取，祖先结果与后代结果共享同一冻结引用；数组一律按原下标解析。
- 同一连接上未声明订阅的工具保持原协议，交付完整 `arguments`。
- 未选 token 以有界状态机流式扫描，不随未选字符串拉长或同构、单项有界的未选数组元素追加而增加留存内存；选中子树捕获后仍走原 JSON 解析、深度与重复键校验。
- 完整参数仍按原协议校验并按全量字节计费；任意字节切分下成功结果一致；取消或失败的调用不交付参数。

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

### 按工具订阅参数路径

声明每个工具的订阅路径，接着逐字节喂入增量并提交。每条路径得到不可变值或缺失状态，显式空值可辨认，重叠路径共享冻结引用；未订阅工具仍交付完整参数。

`node examples/workflows.js subscriptions`

### 未选数据增长下的内存稳定

固定帧大小、并发与选中结果，接着拉长未选字符串并追加同构、单项有界的未选数组元素。选中结果保持一致，接收与提交所需的额外内存保持稳定。

`node examples/workflows.js selectionMemory`
