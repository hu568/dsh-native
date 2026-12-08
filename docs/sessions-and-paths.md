# 会话与路径

## 会话是一次事件日志

一个会话不再是一份被反复重写的 JSON，而是一条**只增不改的事件日志**（append-only）。
模型看到的历史、标题、用量都由这条日志投影出来：

- 每次保存只追加新事件，已经提交的事件永远不会被重写。
- 标题、用量、统计是投影，不是存储的权威值。
- 崩溃、迁移、修复都有明确的对象：事件。

事件模型与投影在 `src/session-log.ts`（纯逻辑，不碰文件），文件格式在
`src/session-store.ts`（header + 段文件），目录选择与旧 API 在 `src/session.ts`。

## 事件模型

### 六类事件

每一条事件都有 `seq`（会话内从 0 连续递增）与 `at`（epoch 毫秒）。
`data` 的字段是封闭的，没有扩展位。

| 事件 | `data` | 参与消息投影 |
|---|---|---|
| `user/message` | `{ content }` | 是 |
| `assistant/message` | `{ content, toolCalls? }` | 是 |
| `tool/result` | `{ toolCallId, content, isError? }` | 是 |
| `usage` | `{ promptTokens, completionTokens }` | 否 |
| `title/set` | `{ title }` | 否 |
| `session/recovered` | `{ reason, addedToolResults }` | 否 |

前三条叫 **surface 事件**：它们按顺序折成 `Message[]`。后三条是**日志事件**，
只影响标题、用量和修复记录，不产生消息。

```ts
// src/session-log.ts
export const SESSION_FORMAT_VERSION = 1;

export type SessionEvent =
  | { seq: number; at: number; type: "user/message"; data: { content: string } }
  | { seq: number; at: number; type: "assistant/message"; data: { content: string; toolCalls?: ToolCall[] } }
  | { seq: number; at: number; type: "tool/result"; data: { toolCallId: string; content: string; isError?: boolean } }
  | { seq: number; at: number; type: "usage"; data: { promptTokens: number; completionTokens: number } }
  | { seq: number; at: number; type: "title/set"; data: { title: string } }
  | { seq: number; at: number; type: "session/recovered"; data: { reason: string; addedToolResults: number } };

/** 写入端用的形状：没有 seq，at 可省略。 */
export type SessionEventInput =
  | { type: "user/message"; data: { content: string }; at?: number }
  | { type: "assistant/message"; data: { content: string; toolCalls?: ToolCall[] }; at?: number }
  | { type: "tool/result"; data: { toolCallId: string; content: string; isError?: boolean }; at?: number }
  | { type: "usage"; data: { promptTokens: number; completionTokens: number }; at?: number }
  | { type: "title/set"; data: { title: string }; at?: number }
  | { type: "session/recovered"; data: { reason: string; addedToolResults: number }; at?: number };
```

### 不变量

- **只追加**：没有修改、删除、替换事件的语法；写入端只能 `append`。
- **seq 连续**：从 0 开始，跨段连续；缺号、重复、非整数都视为坏日志。
- **类型封闭**：未知 `type`、未知字段、坏 `at` 一律 `TypeError`。这里没有插件，
  也就没有 DSH 的「ignorable 事件」。
- **不存 system**：每次请求的 system 由 `Agent.systemFor` 现算，日志里只存模型真正
  看过的 user / assistant / tool 消息，避免把旧 prompt 当成事实。
- **工具配对**：`assistant/message` 的 `toolCalls` 与后续 `tool/result` 用
  `toolCallId` 配对。`tool/result.content` 就是模型看到的文本（失败时以 `Error: ` 开头），
  `isError` 只给界面用。
- **工具结果必须落盘**：assistant 带 `toolCalls` 却没有对应结果，下一次请求会被端点
  400 拒绝。所以打开会话时要补结果（见[崩溃修复](#崩溃修复)）。

### 为什么是事件溯源

| 需求 | 事件日志给出的答案 |
|---|---|
| 保存要快 | 只写增量，已提交内容不再重写 |
| 列表要快 | `list()` 只读 header，不读日志 |
| 标题/用量/统计 | 从事件投影，口径只有一处 |
| 崩溃后能继续 | 打开时补 `TOOL_OUTCOME_UNKNOWN` 结果，日志仍然自洽 |
| 以后改格式 | header 有 `version`，迁移有明确入口 |

## 磁盘布局

```text
<root>/
  <id>/                       # v1：一个会话一个目录
    header.json               # { version, id, createdAt, updatedAt, title, cwd? }
    log/
      00000000.jsonl          # 第一段；每行一个 SessionEvent
      00000007.jsonl          # 第二段从 seq 7 开始（文件名 = 段内首个 seq）
      00000012.jsonl.torn     # 坏尾：已摘除的段，不再匹配段名
  <id>.json                   # v0 旧记录（整文件 JSON），迁移成功后删除
  <id>.json.tmp               # v0 写入残留，彻底忽略
```

```mermaid
flowchart TD
    R["会话根目录 sessionDir()"] --> D["&lt;id&gt;/（v1，一个会话一个目录）"]
    R --> V0["&lt;id&gt;.json（v0 旧记录，迁移后删除）"]
    R --> TMP["&lt;id&gt;.json.tmp（写入残留，忽略）"]
    D --> H["header.json<br/>version / id / createdAt / updatedAt / title / cwd"]
    D --> L["log/"]
    L --> S1["00000000.jsonl<br/>seq 0 起的已提交事件"]
    L --> S2["00000007.jsonl<br/>从 seq 7 起"]
    L --> S3["00000012.jsonl.torn<br/>坏尾已摘除"]
    H -->|"list() 只读这里"| LIST["会话列表"]
```

### header.json

| 字段 | 含义 | 写入时机 |
|---|---|---|
| `version` | 格式版本，必须等于 `SESSION_FORMAT_VERSION`（当前 1），否则拒绝加载 | 首次与每次保存 |
| `id` | 会话 id，同时是目录名 | 首次 |
| `createdAt` | epoch ms | 首次，之后不变 |
| `updatedAt` | epoch ms | 每次保存 |
| `title` | 投影标题的缓存，供 `list()` 用 | 每次保存 |
| `cwd` | 会话创建时的工作目录，可选 | 保留已有值（当前门面不设置） |

header 的权威内容都在事件里；它只是「列表页需要的摘要 + 版本号」。标题的真正来源
是 `title/set` 事件与消息投影，header 里的 title 是缓存。

### 段文件

- 文件名 `log/^[0-9]{8}\.jsonl$`，数字是**段内第一条事件的 seq**（8 位补零）。
  第一段几乎总是 `00000000.jsonl`。
- 一次保存 / 一次 `append` = 一个**新段文件**，里面一行一个事件。
  段内事件的 `seq` 与文件名首号、段间顺序都必须连续。
- 正常路径下段一旦写出就不可变：不追加、不覆盖。目标名已存在直接报错（宁可
  失败，也不悄悄覆盖别人的提交）。唯一例外是坏尾摘除：坏段先改名 `.torn`，
  再把其中**已完整**的行按原名重写——被丢弃的只是未提交的残行。
- 按文件名数字排序读，seq 必须从 0 连续。**中间段坏**（缺号、坏 JSON、seq 断裂）
  拒绝加载；**只有最后一段**允许坏尾。
- 坏尾的处理：先把该段 `rename` 成 `<name>.jsonl.torn` 保住现场，再把坏行之前
  的完整事件写回原名（已完整的行不会丢，仍是同一个段名，seq 保持连续）；坏行之后
  的部分视为从未提交，下次保存从那里继续。改名前会先删旧的 `.torn`，同一会话
  不会堆积多个。
- 空会话可以只有 `header.json`、没有段；投影出来是空历史。

## 保存：后缀对齐，只追加增量

门面 `save(record)` 的调用方式没变：宿主仍然传一份**全量** `SessionRecord`。
存储层负责把它和已提交日志对齐，只写新增部分。

```ts
export interface SessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Message[];   // 不含 system
  usage?: Usage;         // 新增，可选；旧调用方不传也工作
}
```

### 算法

1. `open(id)`：读 header 与段，`foldSession` 得到已提交视图 `stored = view.messages`。
   没有会话就是空。
2. 求最大的 `K ∈ [0, min(stored.length, incoming.length)]`，使
   `stored` 的末尾 K 条与 `incoming` 的开头 K 条逐条深相等。
   即「新记录的开头，正好接在已提交历史的末尾」。
3. 正常追加：`stored` 为空时整份转换；否则把 `incoming.slice(K)` 转成
   surface 事件追加。全量历史（`K = stored.length`）表示只有新消息要写；
   `K = incoming.length` 表示没有新消息，只处理用量和标题。
4. 防呆：`K = 0` 而 `stored` 非空，说明这份记录的**任何**开头都无法和已提交
   历史的末尾接上——既不是全量，也不是历史后缀（历史裁剪只会裁掉前面一段，
   后缀一定还重叠）。此时抛 `Error("session history diverged: <id>")`：
   append-only 日志不能改过去。
5. 用量：`record.usage` 与投影用量按字段比较，任一分量增长就追加一条**逐字段
   差值**（各自不小于 0）的 `usage` 事件。传旧记录或省略 `usage` 都不会倒退。
6. 标题：消息追加完后，若 `record.title.trim()` 非空且与投影标题不同，追加
   `title/set`；`header.title` 取投影标题。
7. header：`updatedAt = record.updatedAt`；`createdAt` 首次写入后不变；
   `cwd` 若已存在则原样保留。
8. 一批事件写一个段文件，成功后再用 `tmp + rename` 更新 header。新事件的 `at`
   取 `record.updatedAt`。每一步都可重试：段已存在则报错，绝不覆盖。

后缀对齐是为历史裁剪准备的：`trimHistory` 裁掉的是**发给模型的那份副本**，
`Agent.messages` 保留全量，所以正常保存路径是 `K = stored.length`（只写新消息）。
宿主若传入「已提交历史的后缀 + 新消息」，也能对齐，只追加新消息，不重复、不丢。

```mermaid
flowchart TD
    A["save(record)"] --> B["open(id)：读已提交段并 fold"]
    B --> C["stored = view.messages"]
    C --> D["后缀对齐：求最大 K，使 stored 末尾 K 条等于 incoming 开头 K 条"]
    D --> E{"K 与长度"}
    E -->|"stored 为空"| F["incoming 全量转 surface 事件"]
    E -->|"K = incoming.length"| G["没有新消息"]
    E -->|"K &gt; 0 且 K &lt; incoming.length"| H["只追加 incoming.slice(K)"]
    E -->|"K = 0 且 stored 非空"| X["抛 session history diverged"]
    F --> U["usage 差量 → usage 事件"]
    G --> U
    H --> U
    U --> T["标题变化 → title/set"]
    T --> W["写一个新段文件（seq 连续，绝不覆盖）"]
    W --> Z["header.updatedAt / title 用 tmp + rename 更新"]
```

### append：底层事件入口

`append(id, inputs)` 跳过记录层，直接追加事件，供宿主与修复使用：

1. 读当前事件数 `n`，逐条校验 `input`。
2. 分配 `seq = n, n+1, …`，`at` 缺省为当前时间。
3. 写一个新段文件，更新 header（标题取投影）。
4. 返回已提交的 `SessionEvent[]`。

同一个 store 实例内按 id 串行化（promise 队列）：同一进程里并发保存不会撞段名、
不会得到重复 seq。进程之间没有文件锁，跨进程并发写同一会话不在承诺范围内。

## 投影

`foldSession(events)` 是一次全量折叠，返回 `SessionView`：

```ts
export interface SessionView {
  messages: Message[];
  title: string;
  usage: Usage;
}
```

- **messages**：surface 事件按 `seq` 顺序转成 `Message`。
  `assistant/message` 的 `toolCalls` 写进 `tool_calls`；`tool/result` 变成
  `{ role: "tool", tool_call_id, content }`。不含 system。
- **title**：最后一次 `title/set` 优先；没有就用第一条用户消息的第一个非空行，
  超过 60 字符截断加 `…`；一条用户消息都没有就是 `"新会话"`。
  这就是 `titleFor(messages)` 的口径。
- **usage**：所有 `usage` 事件累加。

统计由视图再算，不单独持久化：

```ts
export interface SessionStats {
  messages: number;          // 总消息数
  userMessages: number;
  assistantMessages: number;
  toolResults: number;
  toolCalls: number;         // assistant 消息里 toolCalls 的总数
  turns: number;             // 用户消息边界数，即用户消息条数
}
export function deriveStats(view: SessionView): SessionStats;
```

旧 API 的 `load(id)` 返回 `SessionRecord`，就是 header + 视图再拼一次：

```ts
{ id, title, createdAt, updatedAt, messages, usage? }
```

`usage` 只在有非零用量时出现（两个分量都是 0 就省略，和旧记录一致）。

每次 `open` 都全量 fold。这里没有 DSH 的投影缓存（`(ver, seq, val)`）：本地没有
插件、没有多消费者，几千条消息的折叠远快于维护一套失效协议。

## 打开、加载与修复

### open / load / list / latest

- `open(id)`：`<id>/header.json` → 读全部段 → `foldSession` → 修复 → 返回
  `{ header, events, view }`；没有 v1 目录时尝试 v0 迁移；都没有返回 `null`。
  目录存在却没有 `header.json` 视为坏会话，抛 `TypeError`。
- `load(id)`：`open` 之后拼出 `SessionRecord`。
- `list()`：只读每个 `<id>/header.json`；还没迁移的 v0 才整文件读。
  每行是 `SessionSummary`：`{ id, title, updatedAt }`，全部来自 header。同 id 的 v1
  目录优先于 v0 文件；按 `updatedAt` 降序，同时间按 id 排。
- `latest()`：`list()[0]` 再 `load`。

```mermaid
sequenceDiagram
    participant F as 门面 session.ts
    participant S as session-store.ts
    participant L as session-log.ts
    participant FS as fs/promises
    F->>S: open(id)
    S->>FS: readFile(header.json)
    S->>FS: readdir(log) + readFile(每个段)
    S->>S: 校验 seq 连续 / 摘除坏尾
    S->>L: foldSession(events)
    L-->>S: SessionView（messages / title / usage）
    S->>L: planRepair(events, view)
    alt 尾部有开放 tool_call
        L-->>S: RepairPlan（合成 tool/result + session/recovered）
        S->>FS: 写新段（tmp + rename）
        S->>FS: 更新 header（tmp + rename）
    end
    S-->>F: StoredSession { header, events, view }
    F-->>F: load() 再拼 SessionRecord
```

### 崩溃修复

崩溃或中断最麻烦的残留是「assistant 已发 `toolCalls`，结果还没回来」。这份历史
直接发给模型会被端点 400。打开会话时按下面的规则修：

1. 找到最后一条带 `toolCalls` 的 `assistant/message`。
2. 它之后已经出现的 `tool/result` 按 `toolCallId` 记账。
3. 缺结果的每个 call 合成一条 `tool/result`（`isError: true`）：
   `Error: TOOL_OUTCOME_UNKNOWN: the turn was interrupted before <name> returned. Re-run it only if it is safe to repeat.`
   标记 `TOOL_OUTCOME_UNKNOWN` 是契约，测试按它断言。
4. 追加一条 `session/recovered`，`reason: "open-tool-call"`，
   `addedToolResults` 是补了几条。
5. 若缺结果的 assistant 之后还有 assistant/user 消息，说明这不是尾部开放调用，
   无法安全修复，抛 `cannot repair session: tool call <id> is missing a result before later messages`。

修复是**尽力而为**的落盘：`open` 先构造修复后的事件流与视图，写段失败（只读目录、
空间不足）也仍然返回带合成结果的视图——不能把「查看历史」变成「保存失败」。
写成功时同一次 `open` 只修一次，再次 `open` 不会重复追加 `session/recovered`（幂等）。

## list 只读 header

列表页只读 header，这是这次重构最直接的收益：

- 会话数增长时，`list()` 的代价不随历史长度增长。
- 段文件坏掉只影响 `load`/`open`，`list()` 仍然能显示标题和时间。
- 坏 header 只让**那一个**会话从列表里消失，列表本身照常返回；`load` 到它才报错。
- 还没迁移的 v0 `<id>.json` 是唯一保留的全量读路径；一旦同 id 的 v1 目录存在，
  旧文件被忽略（v1 优先）。
- `list()` 不触发迁移。迁移只发生在 `load`/`open` 命中 v0 时，一次一个会话；
  没有后台批量迁移。

`list()` 不读日志正文，所以列表页永远看不到段文件的损坏。

## 迁移：v0 → v1

v0 是旧的 `<id>.json`（整文件 `SessionRecord`）；v1 是 header + 段文件。

- **触发点**：`load`/`open` 找不到 v1 目录、但存在 `<id>.json`。
- **校验**：沿用旧的严格校验（`id`/`title` 字符串，时间戳数字，`messages` 数组，
  每条消息有字符串 `role` 与 `content`），任何不符抛 `TypeError`。
- **转换**：旧消息逐条变成 surface 事件（user / assistant / tool，
  `tool_calls` 与 `tool_call_id` 原样保留），标题变成 `title/set`。
- **发布顺序**：先写段（`tmp + rename`），再用 `tmp + rename` 发布 header——
  header 的 rename 是迁移的提交点：之前崩溃旧文件仍权威，之后 v1 权威——最后删旧
  `<id>.json`。中途失败不影响旧文件，下次 `load` 会重试；重试时同名段若内容逐字节
  相同就复用，不同就拒绝覆盖。失败只影响这一个会话，错误原样抛给调用方。
- **没有后台迁移**：仓库里已有的 `.sessions/*.json` 会在各自第一次 `load` 时迁移；
  `list()` 在迁移前继续读旧文件。

```mermaid
flowchart TD
    A["open(id)"] --> B{"&lt;id&gt;/header.json 存在？"}
    B -->|"是"| C["读段 + fold"]
    B -->|"否"| D{"&lt;id&gt;.json 存在？"}
    D -->|"否"| E["返回 null"]
    D -->|"是"| F["严格校验旧记录"]
    F --> G["消息 → surface 事件 + title/set"]
    G --> H["写 log 段 + header（tmp + rename）"]
    H --> I["删 &lt;id&gt;.json"]
    I --> C
```

## NSH 的边界：没有 appendFile / open / fsync

这次重构必须按 NSH 的 `fs/promises` 实测能力设计（nsh 0.7.2 / Node 26）：

```text
exists lstat mkdir readFile readdir readlink rename rmdir stat unlink writeFile
```

没有 `appendFile`，没有 `open` / FileHandle，没有 `fsync`；`writeFile(path, data,
{ flag: "a" })` 会截断而不是追加；同步的 `fs` 模块根本不存在。DSH 的
「同一文件追加一行再 fsync」无法照搬。替代方案与它带来的边界：

| DSH 的做法 | 本地做法 | 代价 / 边界 |
|---|---|---|
| 单文件 JSONL 追加一行 | 一次写入 = 一个新段文件 | 会话的段文件数随保存次数增长；读取时按名字合并 |
| `fsync` 保证掉电持久 | 只做 `writeFile(tmp) + rename` | **不承诺 fsync 级持久性**：rename 之后内容可见且不会读到半截，掉电语义由 nsh 运行时决定 |
| 进程内追加锁 | 同一 store 实例内按 id 的 promise 队列 | 跨进程没有锁；并发写同一会话不保证 |
| 原地改 header | `tmp + rename` 覆盖 header | rename 是可见性原子点；段已写而 header 没更新时，`list()` 可能看到旧的 `updatedAt`，下次保存修正 |

明确承诺的只有一条：**已提交的事件永远不会被改写**。坏尾只可能出现在最后一个
未提交完的段；它会被改名成 `.torn` 摘除，其中已完整的行按原名重写回一个新段，
残行丢弃——已提交的事件因此不变，只是承载它们的文件在坏尾路径上被重建一次。

## 门面 API

`src/session.ts` 是会话门面。旧的四个方法保持不变，新增事件层入口：

```ts
export interface SessionStore {
  readonly dir: string;                       // 内存存储是 ""
  save(session: SessionRecord): Promise<void>;
  load(id: string): Promise<SessionRecord | null>;
  list(): Promise<SessionSummary[]>;
  latest(): Promise<SessionRecord | null>;
}

/** StoredSession = { header, events, view } */
export interface SessionLogStore extends SessionStore {
  open(id: string): Promise<StoredSession | null>;
  append(id: string, inputs: readonly SessionEventInput[]): Promise<SessionEvent[]>;
}
```

| 导出 | 说明 |
|---|---|
| `createFileStore(dir)` | 文件存储：header + 段文件 |
| `createMemoryStore()` | 进程内存储：`Map`，重启即丢，语义与文件存储一致 |
| `createSessionStore(dir?)` | 目录为空串时退回内存存储 |
| `store()` | 跟随当前配置目录的缓存 store；目录变了才换 |
| `save(record)` | 记录级保存：后缀对齐后只追加增量 |
| `load(id)` | 读成 `SessionRecord`（含可选 `usage`） |
| `openSession(id)` | 读成 `{ header, events, view }` |
| `append(id, inputs)` | 直接追加事件，返回已提交事件 |
| `list()` | 只读 header 的摘要列表，新到旧 |
| `latest()` | 最新会话 |
| `newSessionId()` | `crypto.randomUUID()` |
| `titleFor(messages)` | 投影标题口径（从 `session-log.ts` 重导出） |

类型 `SessionEvent`、`SessionEventInput`、`SessionHeader`、`SessionView`、
`SessionStats`、`StoredSession`、`SessionLogStore` 也从门面导出；
事件构造器与 `foldSession` / `deriveStats` 由 `src/index.ts` 统一导出，
见[嵌入指南 · 会话](./embedding.md#会话)。

`SessionRecord.usage` 是增量字段：旧宿主不传，行为与以前一致；传了就能在
`load` 后恢复用量显示。

## 界面层的保存节奏

`ui/App.tsx` 自己决定什么时候存，重构后时机不变：

```mermaid
sequenceDiagram
    participant A as Agent
    participant UI as ui/App.tsx
    participant S as session.ts
    A-->>UI: tool_end
    UI->>UI: persistSoon()（≥2000ms 才真的存）
    UI->>S: save(record 含 usage)
    A-->>UI: done
    UI->>S: persist()（轮末必存一次）
```

- 每个工具结果之后尝试保存，但最多每 `2000ms` 一次（`PERSIST_EVERY_MS`），
  免得拖慢流式输出；现在每次只追加增量。
- 一轮结束时必定保存一次。
- 保存失败只写状态栏（`会话保存失败：…`），不影响对话。
- 载入会话时用 `record.usage` 恢复 token 计数，并把它交给 `Agent.resume`，
  让下一次保存的用量差量从已存值继续；旧记录没有 `usage` 就显示 0。

## 与 DSH 的取舍

DSH 的会话层是 `dsh-session` + `dsh-session-projection` + `dsh-session-persistence-jsonl`
+ `dsh-session-format` 等包的组合。本地按 4k 行体量与 NSH 约束做了有意偏离，
**不要修回去**：

| DSH | 本地 | 理由 |
|---|---|---|
| `turn/start`、`turn/end`、`step/start`、`step/end` 事件 | 不写；turn 由用户消息边界从消息投影 | 门面 `save(record)` 拿不到 turn 边界；UI 不改事件钩子 |
| `tool/call` 事件 + 两档修复文案 | 不写；只有「已请求但结果未知」一档，标记写进事件 data | 没有 step 概念，无法区分 started / notStarted |
| `surfaceOp: replace` + contentGeneration | 不写 replace；消息投影就是按序追加 | 本地没有压缩摘要事件；`trimHistory` 只用于请求副本，日志保留全量 |
| 单文件 JSONL 追加 + fsync | 每批一个新段文件 + `tmp/rename` | nsh 无 `appendFile`/`open`/`fsync` |
| 投影缓存 `(ver, seq, val)` | 每次 `open` 全量 fold | 无插件、无多消费者，缓存收益不值一套失效协议 |
| `session/title` 事件是唯一来源 | `title/set` 是来源；`header.title` 只是 `list()` 的缓存 | 列表页不能读日志正文 |
| 未知事件 `ignorable` 保留 | 未知 type 直接拒绝 | 日志类型封闭，没有第三方写者 |
| 修复只在内存合成，下次 save 落盘 | `open` 时尽力落盘，失败才退回内存视图 | 查看历史不应该依赖保存成功 |

### 非目标

明确不做，别偷偷加：cordis / 插件注册表 / 动态加载；`surface/replace` 压缩事件；
fork、sqlite 查询、zstd 压缩；历史格式 v2+；后台自动迁移；改循环语义（工具失败仍是
`Error:` 结果，循环继续）。格式版本与迁移逻辑放在 `session-store.ts`，不单开
`session-format.ts`。

## id 与路径穿越

会话 id 仍是目录名 / 文件名：`/^[A-Za-z0-9_-]{1,128}$/`，不符合直接抛
`invalid session id`。这条校验是路径穿越的唯一防线，不要绕过它（`session-store.ts`
复用同一规则）。

## 路径推导

三个函数、三条链，都在 `src/paths.ts`。

```mermaid
flowchart TD
    subgraph W["workdir()"]
        W1["DSH_WORKDIR"] -->|空| W2["dirname(process.dataDir)"]
        W2 -->|"空，或上一级是根"| W3["appRoot()"]
        W3 -->|空| W4["USERPROFILE / HOME"]
        W4 -->|空| W5["空串（调用方落回进程目录）"]
    end
    subgraph S["sessionDir()"]
        S1["DSH_SESSION_DIR"] -->|空| S2["&lt;dataDir&gt;/assistant/sessions"]
        S2 -->|空| S3["&lt;appRoot&gt;/.sessions"]
        S3 -->|空| S4["空串（只存内存）"]
    end
```

`dataDirectory()` 就是 `process.dataDir`，没有就是 `""`。测试或被宿主收走了
`process` 权限的宿主可以用 `setDataRoot(dir)` 固定，传 `null` 恢复。

`store()` 在 `sessionDir()` 的基础上再决定用文件还是内存：

```mermaid
flowchart TD
    A["store()"] --> B["defaultDir()"]
    B --> C["config.sessionDir"]
    C -->|非空| F["createFileStore(dir)"]
    C -->|空| D["dataDirectory()"]
    D -->|非空| F2["createFileStore(&lt;data&gt;/assistant/sessions)"]
    D -->|空| E["paths.sessionDir()"]
    E -->|非空| F3["createFileStore(&lt;app&gt;/.sessions)"]
    E -->|空| M["createMemoryStore()"]
    F --> SAVED["缓存：目录变了才换 store"]
    F2 --> SAVED
    F3 --> SAVED
    M --> SAVED
```

`nsh test`（`process.dataDir` 为 `null`）与 web 目标都没有数据根，所以那里的会话
落在 `<appRoot>/.sessions`。这就是为什么仓库里有一个 `.sessions/`，它已被
`.gitignore` 忽略。

### 根不是目录

三条链的每一级都可能算出「根」：POSIX 的 `/`，Windows 的盘根 `D:\`，以及
`path.resolve("/src", "..")` 在 Windows 上给出的盘符相对根 `D:`。它们看起来像路径，
却都不是哪个应用的目录，谁也不能往里写。所以规则只有一条：**解析到根就是没有这个目录**，
交给下一级回落。

| 情形 | 结果 |
|---|---|
| 模块就在应用目录里（`App.tsx` 在根、`src/paths.ts` 在根下），nsh 给出根相对路径 `/src/paths.ts` | `appRoot()` 是 `""`，不是 `D:` |
| 打包产物没有自己的目录（合成根解析成 `/`） | `appRoot()` 是 `""` |
| 数据根直接挂在盘根下（`D:\.dsh`），`dirname` 是 `D:\` | 跳过，继续问 `appRoot()` / 家目录 |
| 家目录也读不到（`USERPROFILE` 与 `HOME` 都没授予） | `workdir()` 是 `""`，工具层落回进程目录 |

Windows 上这条界线踩过一次：旧守卫只拒绝 `/`，于是 `D:` 被当成应用目录返回，会话目录
变成 `D:\.sessions`，每次读写都被 `capabilities.fs` 拒绝。现在 `isDriveRoot()` 把
`D:`、`D:\`、`D:/` 一并挡掉。

`workdir()` 的最后一格是 `USERPROFILE` / `HOME`（读环境，不调 `os.homedir()`——后者要
宿主授权 `capabilities.homeDir`，没授权就抛），再没有就是 `""`。**不是 `/`**：Windows 上
`/` 解析成当前盘的根，那是管理员都未必能写的目录，把它交给工具等于让每条命令都失败。

`appRoot()` 从 `import.meta.url` 推：`file:` 与 `asset:` 两种 URL 都会先解码成
原生路径。推导逻辑拆成了纯函数 `appRootOf(url)`，因为真正的 `import.meta.url` 由构建
决定，测试没法把它换成「根相对形态」再跑一遍，而这条路径恰恰在 Windows 上出过错。
`modulePath(url)` 单独暴露，因为 web 目标的 `asset://` 前缀和桌面端的 `file://` 不一样。

### 两种路径写法是同一个文件

`fs.cleanPath()` 把 `\` 和 `/` 都当分隔符，并把盘符当成根：`D:\repo\work` 与
`D:\repo/work` 归一化后都是 `D:/repo/work`。

为什么需要这条：工具层用 `node:path` 解析，Windows 上产出反斜杠；而测试里的内存树是按
作者写的键播种的（可能用 `join()`，也可能是 `/` 字面量）。只归一化其中一种写法，同一个
文件就有了两个名字——一次实测里，被播种的 `nsh.json` 因此读不到，网络白名单检查被静默
跳过。代价是：POSIX 上文件名里真带反斜杠会被当成两个路径段。真实目录树不带这种名字，
换一个统一写法是划算的。

盘根同样是根：`parentOf("D:/")` 返回它自己，`cleanPath("D:/")` 保持 `D:/`。这条让
「向上找 `.git`」在盘根处**终止**，而不是原地打转。`tests/fs.test.ts` 与
`tests/paths.test.ts` 钉住这三条。

## 复制进宿主之后会发生什么

```mermaid
flowchart LR
    subgraph R["本仓库"]
        R1["workdir() = 应用目录"]
        R2["sessionDir() = &lt;app&gt;/.sessions"]
    end
    subgraph H["复制进桌面宿主"]
        H1["workdir() = dirname(dataDir)"]
        H2["sessionDir() = &lt;dataDir&gt;/assistant/sessions"]
    end
    R1 -->|process.dataDir 出现| H1
    R2 -->|process.dataDir 出现| H2
```

1. `process.dataDir` 存在（桌面应用都有），于是 `workdir()` 变成数据根的上一级，
   `sessionDir()` 变成 `<数据根>/assistant/sessions`。
2. 源码树里不再出现 `.sessions/`，除非宿主显式设了 `DSH_SESSION_DIR`。
3. 已有的 `.sessions/` 不会自动迁移，迁移与否是宿主的决定。搬法：
   - 旧的 `<appRoot>/.sessions/*.json` 直接拷到新目录，第一次 `load` 时会自动迁移成 v1 目录；
   - v1 会话是目录（`<id>/`），要整目录拷贝，只拷 `header.json` 不够。

`tests/paths.test.ts` 里的 `saves under <data root>/assistant/sessions, not in the app's tree`
钉的就是这条行为。
