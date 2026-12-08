# 界面层

## 位置

只有一个文件：`src/ui/App.tsx`（约 620 行）。它是 `src/` 下唯一 import `nsh` 的模块，也是唯一知道「一次对话长什么样」的地方。

```tsx
// App.tsx 根目录
import { mount } from "nsh";
import { Root } from "./src/ui/App";
mount(Root);
```

## 状态

全部用 nsh 的 `signal`：

| signal | 类型 | 含义 |
|---|---|---|
| `entries` | `Entry[]` | 转录行 |
| `draft` | `string` | 输入框内容 |
| `phase` | `"idle" \| "request" \| "tool"` | 当前在做什么 |
| `status` | `string` | 底部状态栏 |
| `current` | `SessionRecord \| null` | 当前会话（null 表示未保存） |
| `picker` | `SessionSummary[] \| null` | 会话选择器（null 表示关闭） |
| `tokens` | `number` | 累计 token |

下面这些是模块级变量，不进 signal，因为它们不直接参与绘制：`agent`、`controller`、`lastPersistAt`、`skills`、`lastEndpoint`。

转录只画最后 `SHOWN = 200` 行，历史再长，屏幕上也只有一屏的量。

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> request: 发送
    request --> tool: tool_start
    tool --> request: tool_end
    request --> idle: done
    tool --> idle: 中断
    idle --> idle: Ctrl+N / Ctrl+L / Ctrl+P
```

## 一个 Entry 是什么

```ts
interface Entry {
  id: number;
  kind: "user" | "assistant" | "tool" | "error" | "note";
  text: string;
  name?: string;      // 工具名
  isError?: boolean;  // 工具结果失败
  result?: boolean;   // 是结果而非调用
  callId?: string;
  expanded?: boolean; // 结果展开了
}
```

## AgentEvent 到 Entry 的映射

```mermaid
flowchart LR
    subgraph E["AgentEvent"]
        t["text"]
        ts["tool_start"]
        te["tool_end"]
        dn["done"]
    end
    subgraph B["转录行"]
        b1["拼进最后一条 assistant 行<br/>没有就新建"]
        b2["phase = tool<br/>压 tool 行（参数首行 60 字）"]
        b3["phase = request<br/>压 tool 结果行 + persistSoon()"]
        b4["error / note 行"]
    end
    t --> b1
    ts --> b2
    te --> b3
    dn -->|"reason = error"| b4
    dn -->|"reason = aborted / max_steps"| b4
```

| 事件 | 动作 |
|---|---|
| `text` | 追加到最后一条 assistant 行；没有就新建一行 |
| `tool_start` | `phase = "tool"`，压一条 `kind: "tool"`、`result: false` 的行，参数取首行前 60 字符 |
| `tool_end` | `phase = "request"`，压一条 `result: true` 的行；`persistSoon()` |
| `done` / `error` | 压一条 `error` 行 |
| `done` / `aborted` | 压一条「已中断」note |
| `done` / `max_steps` | 压一条「已达到步数上限」note |
| `step` | 不画，只驱动阶段 |

`appendText` 不做「每 token 一行」：它替换数组最后一个元素，把增量拼进同一条 assistant 行。

## 反应式的坑

```tsx
<Each of={visible()} key={(item) => item.id}>
  {(item) => <Line entry={item} onToggle={toggle} />}
</Each>
```

子组件拿到的是 accessor（`item` 是函数），不是值。

```mermaid
flowchart TD
    A["父层 <Each of={visible()}>"] -->|传 accessor| B["子层 Line({ entry: () => Entry })"]
    B -->|每次渲染调用| C["props.entry()"]
    C --> D["读到最新文本<br/>→ 行持续更新"]
    A -->|"错误做法：父层读 item()"| E["把值冻结在创建时"]
    E --> F["症状：回复只吐一个 token 就停"]
```

`blocksOf(props.entry)` 同理：它拿的是 accessor，所以 Markdown 分块跟着文本增长重算。

## 自动滚到底

```ts
effect(() => {
  entries().length;                       // 每来一个 token，长度变化
  scroll?.scrollToEnd({ animated: false });
});
```

只读 `length` 是有意的：读整个数组会让 effect 在每次内容变化时都跑，而长度变化足够表达「多了一行内容」。`animated: false` 是为了不在流式时抖。

## 快捷键

```ts
keymap.bind("ctrl+o", interrupt,     { when: "always", overFocused: true });
keymap.bind("ctrl+n", startNew,      { when: "always", overFocused: true });
keymap.bind("ctrl+l", loadLatest,    { when: "always", overFocused: true });
keymap.bind("ctrl+p", togglePicker,  { when: "always", overFocused: true });
keymap.bind("escape", closePicker,   { when: "always", overFocused: true });
```

`when: "always"` 加 `overFocused: true` 很关键：输入框有焦点时快捷键仍然有效。

| 键 | 作用 |
|---|---|
| `Enter` | 发送（Input 的 `submitBehavior="submit"`） |
| `Ctrl+O` | 中断当前轮 |
| `Ctrl+N` | 新会话 |
| `Ctrl+L` | 载入最近保存的会话 |
| `Ctrl+P` | 打开或关闭会话选择器 |
| `Esc` | 关闭选择器 |

`Ctrl+N` / `Ctrl+L` / `Ctrl+P` 在忙碌时直接返回，不会打断在途的轮。

## send() 的顺序

顺序本身是设计的一部分：

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant UI as send()
    participant Cfg as config.ts
    participant P as providers.ts
    participant S as skills.ts
    participant A as Agent
    U->>UI: Enter(submitted)
    UI->>UI: 空文本或 busy → return
    UI->>UI: 关选择器、清输入、phase=request、压 user 行
    UI->>UI: 新建 AbortController
    UI->>Cfg: loadKey()（.env）
    UI->>P: syncEndpoint()（provider.json）
    alt 指纹变了
        UI->>A: agent.reset()
        UI->>UI: 清 entries / current / tokens
    end
    UI->>S: skillCatalogLine()
    UI->>A: ensureAgent()（有已载会话就 resume）
    UI->>A: run(text, onEvent, signal)
    UI->>UI: persist()
```

`reset()` 必须在 `ensureAgent()` 之前：`ensureAgent()` 会拿当前会话 `resume()`，先 reset 才不会被旧历史又填回去。

## 会话选择器

`picker` 非 null 时，选择器替换转录区域，不是叠在上面。

```mermaid
sequenceDiagram
    participant U as 用户
    participant UI as App
    participant S as session.ts
    U->>UI: Ctrl+P
    UI->>S: list()
    S-->>UI: SessionSummary[]（新到旧）
    UI->>UI: picker.set(list)
    U->>UI: 点 session-<id>
    UI->>S: load(id)
    S-->>UI: SessionRecord
    UI->>UI: current.set(record) · agent = null
    UI->>UI: entries = 记录里的消息
    U->>UI: Esc / Ctrl+P
    UI->>UI: picker.set(null)
```

每行是 `testID={"session-" + id}` 的 `role="button"`，点按即载入。载入时会 `agent = null`，让下一次 `ensureAgent()` 用 `resume()` 重建历史，这也和 `Ctrl+L` 共用同一条路径。

## 视觉

主题在 `src/ui/theme.ts`，GitHub 暗色板：

```ts
colors = { background: "#0d1117", foreground: "#e6edf3", muted: "#8b949e",
           accent: "#58a6ff", error: "#ff7b72", tool: "#d2a8ff", … }
fontSizes = { small: 12, body: 13, title: 14 }
```

`src/ui/markdown.ts` 是够用的分块器：代码围栏、标题、列表项、普通文本，一行一块，不做行内解析，也不做嵌套。

标题栏是一行：应用名、模型、会话标签、工作目录名、token 用量、阶段。工作目录只显示最后一段（`baseName`），并且**两种分隔符都算**——nsh 在 Windows 上给的是 `D:\CODE\app`，只按 `/` 切会把整条路径塞进标题栏。这一格也是整行里唯一 `flexShrink: 1` 的：Windows 的用户名比应用名宽，不让它先让位，阶段那一格会被挤出屏幕，应用看起来就像没有状态。

## 测试用的 testID

界面用例依赖这些 id，改动会破坏 `tests/ui.test.tsx` / `ux.test.tsx` / `stream.test.tsx`：

`prompt`、`conversation`、`status`、`phase`、`usage`、`session`、`workdir`、`session-picker`、`session-<id>`。
