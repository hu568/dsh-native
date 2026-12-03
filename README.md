# dsh-native

[![test](https://github.com/hu568/dsh-native/actions/workflows/test.yml/badge.svg)](https://github.com/hu568/dsh-native/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![nsh](https://img.shields.io/badge/runs%20on-Native%20Shell-6b8afd.svg)](https://nsh.dev)

**DSH, natively.** 一个能直接搬进 [Native Shell](https://nsh.dev) 应用的 agent 模块：
**agent 循环 + 7 个工具**，没有插件系统，没有 cordis，没有动态加载。

它是 deepseek-harness 的 `packages/bundle/sdk-minimal` 在 nsh 上的重写。循环语义、工具声明、
消息形状与原版一致，少掉的只是外面那一圈脚手架。

> `native` 同时指 **Native Shell** 和"原生实现"：DSH 的内核，用 nsh 的方式写一遍。
> 环境变量仍然全部是 `DSH_*` —— 名字保留血统，代码不留包袱。

## 它是什么

- **一个能跑的 nsh 应用**：`nsh run` 就用，终端（`--target tui`）与桌面窗口是同一份代码。
- **一个不依赖界面的内核**：`src/` 下只有 `ui/App.tsx` import 了 `nsh`；`Agent`、`runLoop`、
  `Transport`、`SessionStore` 都可以单独拿出来用。
- **一份能读完的参考实现**：`src/` 约 2600 行（含注释），读一遍就能装进脑子。

## 它不是什么

- **不是插件运行时。** `src/tools/index.ts` 里的一张数组就是全部工具，构建期写死。
- **不是 SDK / JSON-RPC 服务端。** 那层是给外部客户端用的；这里界面就在应用内。
- **不是 MCP 宿主。** 没有动态加载，也就没有 `mcp_*`。
- **不是多平台沙箱。** `nsh.json` 的 `capabilities` 是唯一的权限面，代码里没有第二套。

## 跑起来

```sh
cp .env.example .env          # 填入 DEEPSEEK_API_KEY
nsh run --target tui          # 终端里跑
nsh run                       # 桌面窗口里跑
```

### 配置

`.env` 放在应用旁边，或直接给进程环境；`.env` 优先。

| 变量 | 作用 | 默认 |
|---|---|---|
| `DEEPSEEK_API_KEY` | 必填，DeepSeek 的 key | — |
| `DSH_MODEL` | 模型 | `deepseek-chat` |
| `DSH_BASE_URL` | 兼容 OpenAI 的 endpoint | `https://api.deepseek.com` |
| `DSH_SYSTEM_PROMPT` | 人设 | 一句软件工程师 |
| `DSH_MAX_TOKENS` | 单次回复上限 | 8192 |
| `DSH_TEMPERATURE` | 采样温度 | 0.3 |
| `DSH_WORKDIR` | 工具的工作目录 | 应用所在目录 |
| `DSH_SESSION_DIR` | 会话存放目录 | `<应用>/.sessions` |
| `DSH_MAX_STEPS` | 一轮最多几次模型请求 | 40 |
| `DSH_COMMAND_TIMEOUT_MS` | `bash` 超时 | 300000 |
| `DSH_MAX_OUTPUT_LINES` | 工具输出最多保留几行 | 400 |
| `DSH_MAX_LINE_LENGTH` | 单行最多保留几个字符 | 2000 |
| `DSH_READ_LIMIT` | `read` 默认读几行 | 2000 |
| `DSH_HISTORY_LIMIT` | 历史最多保留几条消息 | 200 |
| `DSH_RETRY_LIMIT` | 请求级重试次数（429/5xx/断流） | 2 |
| `DSH_RETRY_DELAY_MS` | 重试退避基数 | 800 |

全部可调项都在 `src/config.ts` 的一个 `config` 对象里，这里没有第二处配置面。

### 快捷键

`Enter` 发送 · `Ctrl+O` 中断 · `Ctrl+N` 新会话 · `Ctrl+L` 载入最近 · `Ctrl+P` 切换会话。

## 集成到别的 nsh 应用

内核不 import 任何界面 API，所以是复制而不是安装：

1. 复制 `src/config.ts`、`model.ts`、`sse.ts`、`client.ts`、`agent.ts`、`session.ts`、`paths.ts`
   和整个 `src/tools/`。
2. 自己写界面：
   - 省事：`new Agent(config.systemPrompt, workdir())`，订阅它吐出的 `AgentEvent`；
   - 更细：直接调 `runLoop({ messages, specs, runTool, chat, maxSteps, onEvent, signal })`，
     每一步都可注入。
3. 宿主应用的 `nsh.json` 里声明 capabilities：网络（模型 endpoint）、文件读写、`/bin/bash`。
4. 换 provider 就换 `Transport`；换工具集就改 `src/tools/index.ts` 那张数组 —— 只有这一处。
5. `paths.ts` 用 `import.meta.url` 定位应用目录，复制过去后自然指向宿主应用，
   `DSH_WORKDIR` / `DSH_SESSION_DIR` 可以覆盖。

## 结构

```
App.tsx                  mount(Root)，仅此一行意图
src/
  config.ts              所有可调项，一个 config 对象；.env 解析（nsh 的 process.env 只读）
  model.ts               线协议类型（Message / ToolCall / ToolSpec）与 AgentEvent
  sse.ts                 纯函数：SSE 分帧 + delta 解析（可单测）
  client.ts              一次流式 chat-completions 请求；Transport 可注入；请求级重试
  agent.ts               循环、历史裁剪、Agent 类
  session.ts             会话持久化：整文件写入 + rename，无锁（nsh 没有文件锁）
  paths.ts               import.meta.url → 应用目录（file:/asset: URL 解码）
  tools/
    types.ts             Tool / ToolContext / Exec 契约与参数取值助手
    exec.ts              process.spawn 的真实实现
    clip.ts              公共裁剪：按行/按字节的 head 与 tail、单行裁剪、截断提示
    bash.ts read.ts write.ts edit.ts ls.ts grep.ts glob.ts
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
| `llm` + `llm-deepseek` + `llm-retry` + `token-meter` | `client.ts` 一次请求 + 重试；用量在 `Agent.usage` |
| `tools` + `tool-registry-native` + `tool-fs` + `persistent-bash` | `tools/index.ts` 的数组 + 每个工具一个文件 |
| `session` + `session-projection` + `session-title` + `sessions` | `session.ts`：一个 JSON 一个会话 |
| `system-prompt` + `working-directory` + `sandbox-policy` | `config.systemPrompt` + `paths.workdir()` + `nsh.json` capabilities |
| `compaction-basic` + `image-offload` | `agent.ts` 的 `trimHistory`（保留 system，不拆散 tool 配对） |
| `pty` + `terminal-bash` | `process.spawn`（nsh 没有 PTY，用一次性命令 + 超时等价） |

## 工具

7 个，与 pi 的内置工具一一对应：`bash`、`read`、`write`、`edit`、`ls`、`grep`、`glob`（pi 的 `find`）。

`list` 那个树状列举已被 `ls` 取代：pi 的 `ls` 只列一层、目录带 `/` 后缀、默认 500 条，
模型想看深一层就再调一次，比自造的 `depth` 参数更简单。

pi 的 `powershell`（本仓库只跑 Linux，`nsh.json` 也只授权 `/bin/bash`）与三个内置扩展
（`codemode`、`tool_search`、`mcp_*`）没有对等实现：`powershell` 与 `codemode` 是平台和
运行时不提供（打包运行时禁掉了 `new Function` / `eval`），`tool_search` 与 `mcp_*` 则与
“构建期写死工具集、无动态加载”直接冲突。

**循环的不变量**（由 `tests/loop.test.ts` 钉住）：

- 有 `tool_calls` 就执行 → 结果作为 `role: "tool"` 回填 → 再请求；没有就停。
- 工具抛错、未知工具、参数 JSON 解析失败，全部变成一条 `Error: …` 的 toolResult，**不中断循环**。
- 同一轮的多个调用并发执行，各自回填。
- `maxSteps` 收敛，`abort` 立即返回。
- 工具声明是标准 JSON Schema，直接塞进 `tools[].function.parameters`。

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
**别把它当一个沙箱用**——要收窄就改这三处，这是唯一需要改的权限面。

## 测试

```sh
nsh test                                    # 全量：SSE、循环、工具、会话、界面、流式（网络打桩）
nsh test --target tui tests/e2e.test.tsx    # 真模型 + 真 bash，端到端
nsh check                                   # 类型检查
```

当前：`88 tests: 88 passed, 0 failed`（约 1 秒），另有 `tests/e2e.test.tsx` 需要真 key。

CI 在 `ubuntu-24.04` 上跑同样的 `nsh check` + `nsh test`（见
[`.github/workflows/test.yml`](./.github/workflows/test.yml)）。装 nsh 只需一行
`curl -fsSL https://nsh.dev/install.sh | sh`；`.tsx` 用例即使不画窗口也要 GTK 4 与
WebKitGTK 6.0，所以 runner 上先装 `libgtk-4-1 libwebkitgtk-6.0-4`。

## 已知边界

一开始列的五项都做完了：可中断的 bash、`read` 的按行裁剪、同轮工具并发、请求级重试、
会话选择器。仍然不做的是前面“它不是什么”里那几条——它们不是待办，是边界：

- 插件化、动态加载：工具集是 `src/tools/index.ts` 的一张数组。
- `powershell`：本仓库只跑 Linux，`nsh.json` 只授权 `/bin/bash`。
- `codemode`：打包运行时禁掉了 `new Function` / `eval`。
- `mcp_*`、`tool_search`：都要运行时发现工具，与写死的注册表冲突。
- 图片输入、compaction 摘要：`trimHistory` 只丢最老的消息；要摘要就在那一处加一次请求。

## 与原版 sdk-minimal 的差异

- **没有 JSON-RPC / SDK 客户端。** 那层是给外部 SDK 用的；这里界面在应用内。
- **没有 MCP。** sdk-minimal 会挂一次 MCP resources；这里没有，因为工具集是写死的。
- **没有图片输入、没有 compaction 摘要。** 历史裁剪是丢掉最老的消息，而不是让模型总结。
  真要压缩，在 `agent.ts` 的 `trimHistory` 里加一次摘要请求即可，位置就那一处。
- **没有文件锁、没有 PTY、没有动态 import。** nsh 没有这些；等价做法见上表。
- **没有 `powershell`、没有 `codemode`、没有 `tool_search`。** 前两个是平台与运行时不提供
  （只授权 `/bin/bash`；打包运行时禁掉了 `new Function` / `eval`），第三个与“构建期写死工具集”
  冲突。

## 许可

[MIT](./LICENSE) © 2026 hu568

上游 deepseek-harness 与本项目是重写关系（对照阅读，不含其源码分发），代码为本仓库独立实现。
如果你打算把本项目的代码合回上游，请自行确认上游的授权条款。
