# nsh-agent

把 deepseek-harness 的 `packages/bundle/sdk-minimal` 用 [Native Shell](https://nsh.dev) 重写成一个
极简 coding agent：**agent 循环 + 工具调用**，没有插件系统，没有 cordis，没有动态加载。

- **组成是构建期写死的。** `src/tools/index.ts` 里一张数组就是全部工具；根 `App.tsx` 的
  `mount(Root)` 就是全部界面。sdk-minimal 那 22 个插件、几万行运行时，在这里是 19 个源文件、
  **约 1960 行**（含界面与注释，不含测试）。
- **循环语义与原来一致。** 有 `tool_calls` 就执行 → 结果作为 `role: "tool"` 消息回填 → 再次请求；
  没有 `tool_calls` 就停。工具抛错、未知工具、参数 JSON 解析失败，全部变成一条
  `Error: …` 的 toolResult，**不会中断循环**。
- **工具声明仍是标准 JSON Schema**，直接塞进 `tools[].function.parameters`。
- 跑在 nsh 上：一个 TSX 应用，终端（`--target tui`）和桌面窗口都能跑，代码是同一份。

```
1500 行左右，读一遍就能装进脑子里。
```

## 跑起来

```sh
cp .env.example .env          # 填入 DEEPSEEK_API_KEY
nsh run --target tui          # 终端里跑
nsh run                       # 桌面窗口里跑
```

也可以在 `.env` 里设：

| 变量 | 作用 | 默认 |
|---|---|---|
| `DEEPSEEK_API_KEY` | 必填，DeepSeek 的 key | — |
| `DSH_MODEL` | 模型 | `deepseek-chat` |
| `DSH_BASE_URL` | 兼容 OpenAI 的 endpoint | `https://api.deepseek.com` |
| `DSH_SYSTEM_PROMPT` | 人设 | 一句软件工程师 |
| `DSH_WORKDIR` | 工具的工作目录 | 应用所在目录 |
| `DSH_SESSION_DIR` | 会话存放目录 | `<应用>/.sessions` |
| `DSH_MAX_STEPS` | 一轮最多几次模型请求 | 40 |
| `DSH_COMMAND_TIMEOUT_MS` | bash 超时 | 300000 |

快捷键：`Enter` 发送，`Ctrl+O` 中断，`Ctrl+N` 新会话，`Ctrl+L` 载入最近的会话。

## 结构

```
App.tsx                  mount(Root)，仅此一行意图
src/
  config.ts              所有可调项，一个 config 对象；.env 解析（nsh 的 process.env 只读）
  model.ts               线协议类型（Message/ToolCall/ToolSpec）与 AgentEvent
  sse.ts                 纯函数：SSE 分帧 + delta 解析（可单测）
  client.ts              一次流式 chat-completions 请求；Transport 可注入
  agent.ts               循环、历史裁剪、Agent 类
  session.ts             会话持久化：整文件写入 + rename，无锁（nsh 没有文件锁）
  paths.ts               import.meta.url → 应用目录（asset: URL 解码）
  tools/
    types.ts             Tool / ToolContext / Exec 契约与参数取值助手
    exec.ts              process.spawn 的真实实现
    bash.ts read.ts write.ts edit.ts list.ts grep.ts glob.ts
    index.ts             构建期写死的注册表
  ui/
    App.tsx              一个屏幕：会话、状态、输入框
    markdown.ts          够用的 Markdown 分块（代码块/标题/列表）
    theme.ts             颜色与字号
tests/                   纯逻辑单测 + 一个真模型的端到端
```

## 为什么这样切

| 原来（cordis 树里的行） | 现在 |
|---|---|
| `sdk-jsonrpc-server`、`sdk-app-startup` | 直接 `mount(Root)`，没有协议层 |
| `llm` + `llm-deepseek` + `llm-retry` + `token-meter` | `client.ts` 一次请求；失败就是一条错误消息 |
| `tools` + `tool-registry-native` + `tool-fs` + `persistent-bash` | `tools/index.ts` 的数组 + 每个工具一个文件 |
| `session` + `session-projection` + `session-title` + `sessions` | `session.ts`：一个 JSON 一个会话 |
| `system-prompt` + `working-directory` + `sandbox-policy` | `config.systemPrompt` + `paths.workdir()` + nsh 的 `nsh.json` capabilities |
| `compaction-basic` + `image-offload` | `agent.ts` 的 `trimHistory`（保留 system，不拆散 tool 配对） |
| `pty` + `terminal-bash` | `process.spawn`（nsh 没有 PTY，用一次性命令 + 超时等价） |

真正跑起来的工具是 7 个：`bash`、`read`、`write`、`edit`、`list`、`grep`、`glob`。

## 权限

nsh 用 `nsh.json` 的 `capabilities` 管外部世界，这里声明的是：

```json
{
  "network": { "hosts": ["api.deepseek.com", "*.deepseek.com"] },
  "fs": { "read": ["${homeDir}"], "write": ["${homeDir}"] },
  "process": { "execute": ["/bin/bash"] }
}
```

也就是"开发机上的 `danger-full-access`"：整个 home 可读写，bash 能跑任何命令。
要收窄就改这三处——这是唯一需要改的权限面，代码里没有第二套沙箱。

## 测试

```sh
nsh test                            # 全量：SSE、循环、工具、会话、界面、流式（网络打桩）
nsh test --target tui tests/e2e.test.tsx   # 真模型 + 真 bash，端到端
nsh check                           # 类型检查
```

循环的不变量由 `tests/loop.test.ts` 钉住：工具抛错 → `Error:` 结果、坏 JSON → `Error:` 结果、
未知工具 → `Error:` 结果、多个调用各自回填、`maxSteps` 收敛、`abort` 立即返回。

## 计划

还没做的事在 [`PLAN/`](./PLAN/README.md)：中断不住的 bash、`read` 的每行裁剪、
工具并发、请求级重试、会话选择器。每份文件自带现状、改法和验收标准。

## 与原版 sdk-minimal 的差异

- **没有 JSON-RPC / SDK 客户端。** 那层是给外部 SDK 用的；这里界面在应用内。
- **没有 MCP。** sdk-minimal 会挂一次 MCP resources；这里没有，因为工具集是写死的。
- **没有图片输入、没有 compaction 摘要。** 历史裁剪是丢掉最老的消息，而不是让模型总结。
  真要压缩，在 `agent.ts` 的 `trimHistory` 里加一次摘要请求即可，位置就那一处。
- **没有文件锁、没有 PTY、没有动态 import。** nsh 没有这些；等价做法见上表。