# 架构总览

## 出发点

dsh-native 是 deepseek-harness 的 `packages/bundle/sdk-minimal` 在 Native Shell 上的重写。
它保留了循环语义、工具声明和消息形状，去掉的是外面那一圈脚手架：没有 cordis 依赖树、
没有 JSON-RPC 服务端、没有插件注册表、没有 MCP 宿主。

少掉这些之后，剩下的两条边界定义了整个项目：

1. **内核不 import 界面 API。** `src/` 下只有 `ui/App.tsx` 碰 `nsh`。
   其余模块（循环、SSE、裁剪、工具、会话）都能用 Node 直接跑。
2. **权限面只有一处。** `nsh.json` 的 `capabilities` 是外部世界的全部边界，
   代码里不存在第二套沙箱策略。

## 模块图

```mermaid
flowchart TB
    app["App.tsx<br/>mount(Root)"]
    ui["ui/App.tsx<br/>状态机 + 转录行<br/><i>唯一 import nsh</i>"]
    agent["agent.ts<br/>Agent · runLoop · trimHistory"]
    client["client.ts<br/>一次流式请求 + 重试"]
    sse["sse.ts<br/>纯函数：分帧 / delta / usage"]
    prov["providers.ts<br/>provider.json 解析"]
    sec["secrets.ts<br/>引用文法 · normalizeApiKey"]
    secf["secrets-file.ts<br/>凭据文件读写"]
    tools["tools/index.ts<br/>9 个工具的数组"]
    toolimpl["tools/*.ts<br/>每个工具一个文件"]
    exec["tools/exec.ts<br/>process.spawn"]
    sess["session.ts<br/>一个 JSON 一个会话"]
    paths["paths.ts<br/>workdir / sessionDir"]
    cfg["config.ts<br/>一个 config 对象"]
    fs["fs.ts<br/>FsLike + 内存实现"]
    skills["skills.ts<br/>SKILL.md 发现"]

    app --> ui
    ui --> agent
    ui --> sess
    ui --> skills
    agent --> client
    agent --> tools
    agent --> cfg
    client --> sse
    client --> prov
    client --> cfg
    prov --> sec
    prov --> secf
    ui --> secf
    secf --> sec
    tools --> toolimpl
    toolimpl --> exec
    toolimpl --> fs
    toolimpl --> cfg
    sess --> paths
    sess --> cfg
    paths --> cfg
    prov --> paths
    skills --> fs
    skills --> paths
```

依赖方向单向：`ui → agent → tools/client → config/paths/fs`。
没有循环依赖：`tools/` 不 import `agent`，`client` 不 import `agent`。

## 一条消息的完整旅程

以「用 bash 跑 `echo hi`」为例，从按键到屏幕上出现结果：

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant UI as ui/App.tsx
    participant A as Agent
    participant L as runLoop
    participant C as client.ts
    participant E as 模型端点
    participant T as bash 工具
    participant S as session.ts

    U->>UI: Enter
    UI->>UI: loadKey() / syncEndpoint()
    UI->>A: run(text, onEvent, signal)
    A->>A: messages.push(user)
    loop step 0..maxSteps
        A->>L: runLoop(...)
        L->>L: specsFor() → ToolSpec[]
        L->>C: chat(messages, specs)
        C->>C: resolveProvider() → url/headers/body
        C->>E: POST /chat/completions (stream)
        E-->>C: SSE chunks
        C-->>L: ChatResult {content, toolCalls, usage}
        L->>L: messages.push(assistant + tool_calls)
        alt 有 tool_calls
            L->>T: Promise.all(runTool)
            T-->>L: "exit code: 0\nhi"
            L->>L: messages.push(tool 结果)
            L-->>UI: onEvent(tool_start / tool_end)
        else 没有 tool_calls
            L-->>A: reason: "stop"
        end
    end
    A-->>UI: onEvent(done)
    UI->>S: persist()
    S-->>UI: 写入 <id>.json
```

关键点：**每一次对模型的请求都会重新走一遍 `resolveProvider()` 和 `specsFor()`**，
所以中途改 `provider.json` 或换工具集，下一请求就能看到。这是刻意的——
`Agent` 的构造参数只是一份初始值，不是快照。

## 目录结构

```
App.tsx                 mount(Root)，仅此一行意图
src/
  config.ts             所有可调项，一个 config 对象；.env 解析
  model.ts              线协议类型（Message / ToolCall / ToolSpec）与 AgentEvent
  sse.ts                纯函数：SSE 分帧 + delta 解析（可在 Node 单测）
  client.ts             一次流式 chat-completions 请求；Transport 可注入；请求级重试
  agent.ts              循环、历史裁剪、Agent 类
  session.ts            会话持久化：整文件写入 + rename，无锁
  paths.ts              工作区 / 会话目录：宿主数据根优先，应用目录兜底
  fs.ts                 FsLike（8 个方法）+ realFs + createMemoryFs
  skills.ts             技能发现：workdir / 仓库根（向上找 .git）/ home 三级
  providers.ts          provider.json：active provider → baseUrl / key / headers / models
  secrets.ts            凭据引用的纯语义：文法、normalizeApiKey、解析优先级
  secrets-file.ts       .credentials.yaml 的解析、行级补丁、原子写、路径
  index.ts              公开门面：宿主只 import 这一层
  tools/
    types.ts             Tool / ToolContext / Exec 契约与参数取值助手
    exec.ts              process.spawn 的真实实现
    clip.ts              公共裁剪：按行/按字节的 head 与 tail、单行裁剪、截断提示
    bash.ts read.ts write.ts edit.ts ls.ts grep.ts glob.ts
    skill.ts             按名字取一个 SKILL.md 的正文
    web.ts               web_search：外部搜索（endpoint/key 从环境读）
    index.ts             构建期写死的注册表
  ui/
    App.tsx              一个屏幕：会话、状态、输入框
    markdown.ts          够用的 Markdown 分块
    theme.ts             颜色与字号
tests/                   纯逻辑单测 + 界面用例 + 一个真模型端到端
docs/                    本目录
```

## 每个模块的责任边界

| 模块 | 负责 | 不负责 |
|---|---|---|
| `agent.ts` | 一轮的步数、工具调用与回填、历史裁剪、用量累计 | HTTP、SSE 解析、会话落盘 |
| `client.ts` | 一次请求：组 URL/头/体、重试、把流读成 `ChatResult` | 历史管理、工具执行 |
| `sse.ts` | 纯函数：分帧、`choices[0].delta`、`usage` | 网络、状态 |
| `tools/*` | 每个工具一件事，输入参数、输出字符串 | 权限判定、循环控制 |
| `tools/types.ts` | 工具契约、`FsLike` 取值、参数助手 | 具体工具的语义 |
| `fs.ts` | 8 个方法的抽象 + 内存实现 | 路径策略（在 `paths.ts`） |
| `paths.ts` | 工作区 / 会话目录的推导链 | 目录创建（在 `session.ts`） |
| `session.ts` | 一个 JSON 一个会话，整写 + rename | 何时保存（在 UI） |
| `providers.ts` | 读 `provider.json`、按优先级解析端点与 key | 发请求（在 `client.ts`）、落盘凭据 |
| `secrets.ts` | 引用文法、`normalizeApiKey`、`resolveSecret` 的层顺序 | 任何文件 I/O |
| `secrets-file.ts` | 凭据文件的解析、行级补丁、原子写、路径推导 | 选择用哪一层（在 `secrets.ts`） |
| `skills.ts` | 发现与解析 `SKILL.md` | 把正文塞进 system（在 UI） |
| `ui/App.tsx` | 状态机、转录行、快捷键 | 任何协议或存储细节 |

## 为什么这样切

| 原来（cordis 树里的行） | 现在 |
|---|---|
| `sdk-jsonrpc-server`、`sdk-app-startup` | 直接 `mount(Root)`，没有协议层 |
| `llm` + `llm-deepseek` + `llm-retry` + `token-meter` | `client.ts` 一次请求 + 重试；用量在 `Agent.usage` |
| `credentials` + `credentials-local` + `llm-pi-ai` 的 `apiKeyEnv` | `secrets.ts` + `secrets-file.ts`；`provider.json` 只写引用 |
| `tools` + `tool-registry-native` + `tool-fs` + `persistent-bash` | `tools/index.ts` 的数组 + 每个工具一个文件 |
| `session` + `session-projection` + `session-title` + `sessions` | `session.ts`：一个 JSON 一个会话 |
| `system-prompt` + `working-directory` + `sandbox-policy` | `config.systemPrompt` + `paths.workdir()` + `nsh.json` |
| `compaction-basic` + `image-offload` | `agent.ts` 的 `trimHistory`（保留 system，不拆散 tool 配对） |
| `pty` + `terminal-bash` | `process.spawn`（nsh 没有 PTY，用一次性命令 + 超时等价） |

## 运行时的三张「全局表」

整个进程只有三处可变全局状态，读代码时记住它们就不会迷路：

```mermaid
flowchart LR
    subgraph G["进程级可变状态"]
        c1["config<br/>refreshConfig() 整体重读"]
        c2["providers 缓存 + pinnedPath<br/>按 mtime 失效"]
        c3["session store 缓存<br/>目录变了才换"]
        c4["pinnedDataRoot<br/>setDataRoot() 固定数据根"]
        c5["credentials 缓存 + pinnedPath<br/>按 mtime/size 失效"]
    end
    env["process.env，再被 .env 的非空值覆盖"] --> c1
    c5 --> c1
    file["provider.json"] --> c2
    dir["sessionDir()"] --> c3
    c4 --> c3
```

四处是**运行时状态**；`pinnedDataRoot`、`pinnedPath`、`setCredentialsPath` 是给测试和宿主
用的**固定钩子**，传 `null` 就恢复默认。
除此之外没有单例、没有事件总线、没有全局队列。
