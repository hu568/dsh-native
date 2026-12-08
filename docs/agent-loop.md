# agent 循环

## 入口

```ts
import { runLoop, Agent } from "./src/agent";
```

循环分三层，从低到高：

```mermaid
flowchart LR
    L["runLoop<br/><i>最纯粹的一轮</i><br/>每一步都可注入"]
    A["Agent<br/><i>一个对话</i><br/>system · 历史 · 用量 · 中断"]
    U["ui/App.tsx<br/><i>订阅 AgentEvent</i><br/>画成转录行"]
    L --> A --> U
```

宿主可以直接换成自己的循环，也可以只换 `Agent` 的注入项，两种做法都不要求改 `src/`。

## runLoop 的不变量

下面这些是契约，由 `tests/unit/loop.test.mjs` 与 `tests/agent.test.ts` 钉住。

1. 有 `tool_calls` 就执行，没有就停。每次请求后把 assistant 消息（含 `tool_calls`）压进历史；`toolCalls.length === 0` 时返回 `reason: "stop"`。
2. 一族 tool 结果整轮回填后才再请求。同一轮的多个调用并发跑（`Promise.all`），按调用顺序回填，不按完成顺序。
3. 工具失败不中断循环。抛错、未知工具名、参数 JSON 解析失败，全部变成一条 `"Error: " + message` 的 toolResult 回填给模型。
4. 参数不是对象也算失败。`parseArgs` 拒绝数组和 `null`，错误信息是 `arguments must be a JSON object`。
5. `maxSteps` 收敛。到上限返回 `reason: "max_steps"`，不抛错。
6. abort 立即返回。每步开始前、请求返回后、工具跑之前都检查 `signal.aborted`；工具执行中的中断由 `exec` 层把子进程杀掉（见[工具系统](./tools.md)）。
7. 声明可以每请求重算。传了 `specsFor` 就在每次请求前调一次；只传 `specs` 就是整轮快照。
8. `onEvent` 抛错会终止本轮。`onEvent` 由宿主提供，抛错冒泡到 `Agent.run` 的 catch，变成 `done: error`。UI 因此只做纯写入。

### LoopResult

```ts
interface LoopResult {
  reason: "stop" | "max_steps" | "aborted";
  messages: Message[];   // 与传入的是同一个数组，原地修改
}
```

`messages` 是原地修改的，`runLoop` 不复制历史。宿主如果要在失败后回滚，自己先 `structuredClone`。

## 一步的形状

```mermaid
flowchart TD
    S["step n 开始"] --> AB1{"signal.aborted?"}
    AB1 -->|是| R1["return aborted"]
    AB1 -->|否| EV["onEvent(step)"]
    EV --> DECL{"有 specsFor?"}
    DECL -->|是| SF["specsFor() 现取声明"]
    DECL -->|否| SS["用整轮快照 specs"]
    SF --> CH["chat(messages, declared)"]
    SS --> CH
    CH --> PUSH["push assistant<br/>(含 tool_calls?)"]
    PUSH --> HAS{"有 tool_calls?"}
    HAS -->|否| R2["return stop"]
    HAS -->|是| AB2{"signal.aborted?"}
    AB2 -->|是| R3["return aborted"]
    AB2 -->|否| START["每个调用发 tool_start"]
    START --> ALL["Promise.all(runTool)<br/>每个失败 → Error: 文本"]
    ALL --> END["按调用顺序 push tool 消息<br/>+ 发 tool_end"]
    END --> AB3{"signal.aborted?"}
    AB3 -->|是| R4["return aborted"]
    AB3 -->|否| NEXT["step n+1"]
```

## Agent 做了什么

```ts
const agent = new Agent("persona", "/work", {
  transport,          // 注入的 HTTP，缺省 fetch
  tools,              // 注入的工具集，缺省 src/tools 的 10 个
  fs,                 // 注入的文件系统，缺省 realFs
  systemFor,          // 每请求重算 system，缺省用构造时的字符串
  cwd,                // 覆盖第二个参数
});
```

`Agent` 在 `runLoop` 之上只加了四件事：

1. system 消息的维护。构造时压一条 system；之后每次请求前用 `systemFor(messages)` 重算并写回 `messages[0]`。
2. 历史裁剪。每次请求前对**请求副本**调用 `trimHistory(request, config.historyLimit)`；`Agent.messages` 保留全量，会话日志因此不会被裁掉。
3. 用量累计。`usage` / `totalTokens` 来自响应里的 `usage` 字段。
4. 信号合成。外部 `signal` 与自己持有的 `AbortController` 用 `AbortSignal.any([signal, inner])` 合并，所以 `agent.abort()` 和调用方中断都有效。

另有三个生命周期方法：

| 方法 | 语义 |
|---|---|
| `reset()` | 清空历史（保留 system）、清零用量、换新的 `AbortController` |
| `resume(messages, usage?)` | 用已存历史替换当前历史，并用已存用量续上计数器；丢弃存储里的 system，用当前的 |
| `abort()` | 中断在途请求，并阻止后续工具调用 |

`resume` 有一处防御：一条 tool 结果如果没有对应的 assistant 调用，端点会拒绝。所以 `resume` 会跳过历史开头连续的 `role: "tool"` 消息。

## trimHistory

```ts
export function trimHistory(messages: Message[], limit: number): void
```

```mermaid
flowchart TD
    A["messages"] --> B{"limit <= 0<br/>或 length <= limit?"}
    B -->|是| Z["什么都不做"]
    B -->|否| C["head = 第0条是 system ? 1 : 0"]
    C --> D["cut = length - max(1, limit - head)"]
    D --> E{"cut <= head?"}
    E -->|是| Z
    E -->|否| F["跳过开头连续的 role: tool<br/>（避免孤立 tool 结果）"]
    F --> G{"cut >= length?"}
    G -->|是| Z
    G -->|否| H["splice(head, cut - head)<br/>保留 system + 尾部窗口"]
```

规则只有三条：

- system 永远保留（如果第 0 条是 system）。
- 从尾部往前保留 `limit - head` 条，但不让窗口以 `role: "tool"` 开头：往后再跳过几条 tool 消息，而不是把孤立的 tool 结果留在最前面。
- 跳过之后如果没有剩任何东西，就不裁剪。宁可超一点，也不给端点一个坏历史。

裁剪只改变这一次请求传出去的数组：`Agent` 先 `slice()` 出副本再裁，所以
`Agent.messages` 与事件日志始终是全量。这里不做摘要，也不做图片卸载。要压缩就在这一处加一次请求。

## 并发与中断的实际行为

两个已知边界：

- 同一轮的工具不限流。5 个 `bash` 就是 5 个并发子进程。要限流就在 `runLoop` 外面套信号量，不改循环本身。
- 重试不重放已输出的文本。`client.ts` 一旦有 text 事件到达 UI，就不再重试；还没吐字时按 `config.retryLimit` 退避重试。见[配置](./configuration.md#重试)。

## AgentEvent

```ts
type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_start"; id: string; name: string; args: string }
  | { type: "tool_end"; id: string; name: string; text: string; isError: boolean }
  | { type: "step"; index: number }
  | { type: "done"; reason: "stop" | "max_steps" | "aborted" | "error"; message?: string };
```

```mermaid
sequenceDiagram
    participant L as runLoop
    participant UI as 订阅者
    L->>UI: step(index=0)
    loop 流式
        L->>UI: text(增量)
    end
    L->>UI: tool_start(id, name, args) × n
    L->>UI: tool_end(id, name, text, isError) × n
    L->>UI: step(index=1)
    L->>UI: text(增量)
    L->>UI: done(reason)
```

顺序保证：

- 一次 `text` 事件是一段增量，客户端已经按到达顺序拼好。
- 同一轮里所有 `tool_start` 都在任何 `tool_end` 之前。
- `done` 恰好一次，且是最后一个事件。
- `step` 在每次请求前发出，`index` 从 0 开始。
