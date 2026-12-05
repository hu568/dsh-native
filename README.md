# dsh-native

[![test](https://github.com/hu568/dsh-native/actions/workflows/test.yml/badge.svg)](https://github.com/hu568/dsh-native/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![nsh](https://img.shields.io/badge/runs%20on-Native%20Shell-6b8afd.svg)](https://nsh.dev)

**DSH, natively.** 一个能直接搬进 [Native Shell](https://nsh.dev) 应用的 agent 模块：
**agent 循环 + 9 个工具**，没有插件系统，没有 cordis，没有动态加载，只有一层
[公开门面](./src/index.ts)（`Agent` / `Tool` / `Transport` / `FsLike` / `SessionStore`）。

它是 deepseek-harness 的 `packages/bundle/sdk-minimal` 在 nsh 上的重写。循环语义、工具声明、
消息形状与原版一致，少掉的只是外面那一圈脚手架。

> `native` 同时指 **Native Shell** 和"原生实现"：DSH 的内核，用 nsh 的方式写一遍。
> 环境变量仍然全部是 `DSH_*` —— 名字保留血统，代码不留包袱。

## 它是什么

- **一个能跑的 nsh 应用**：`nsh run` 就用，终端（`--target tui`）与桌面窗口是同一份代码。
- **一个不依赖界面的内核**：`src/` 下只有 `ui/App.tsx` import 了 `nsh`；`Agent`、`runLoop`、
  `Transport`、`SessionStore` 都可以单独拿出来用。
- **一个可嵌入的内核**：工具不 import `fs/promises` 而是走 `ctx.fs`（`FsLike`，带内存实现），
  `Agent` 接受注入的 `tools` / `systemFor` / `fs`，`resume()` / `reset()` 接管已存会话；
  路径与会话目录跟随宿主数据根（`process.dataDir`），复制进别人的应用不会写进它的源码树。
- **一份能读完的参考实现**：`src/` 约 3400 行（含注释），读一遍就能装进脑子。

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
| `DEEPSEEK_API_KEY` | 必填，DeepSeek 的 key（前缀名之后的兜底，见下） | — |
| `DSH_MODEL` | 模型 | `deepseek-chat` |
| `DSH_BASE_URL` | 兼容 OpenAI 的 endpoint | `https://api.deepseek.com` |
| `DSH_SYSTEM_PROMPT` | 人设 | 一句软件工程师 |
| `DSH_MAX_TOKENS` | 单次回复上限 | 8192 |
| `DSH_TEMPERATURE` | 采样温度 | 0.3 |
| `DSH_WORKDIR` | 工具的工作目录 | 宿主数据根的上一级，没有就用应用目录 |
| `DSH_SESSION_DIR` | 会话存放目录 | `<宿主数据根>/assistant/sessions`，没有数据根则 `<应用>/.sessions` |
| `DSH_ENV_PREFIX` | 这一进程的变量前缀（不带前缀读取，一次算定） | `DSH_` |
| `DSH_MAX_STEPS` | 一轮最多几次模型请求 | 40 |
| `DSH_COMMAND_TIMEOUT_MS` | `bash` 超时 | 300000 |
| `DSH_MAX_OUTPUT_LINES` | 工具输出最多保留几行 | 400 |
| `DSH_MAX_LINE_LENGTH` | 单行最多保留几个字符 | 2000 |
| `DSH_READ_LIMIT` | `read` 默认读几行 | 2000 |
| `DSH_HISTORY_LIMIT` | 历史最多保留几条消息 | 200 |
| `DSH_RETRY_LIMIT` | 请求级重试次数（429/5xx/断流） | 2 |
| `DSH_RETRY_DELAY_MS` | 重试退避基数 | 800 |
| `DSH_WEB_SEARCH_URL` | `web_search` 的 endpoint（OpenAI 风格的 `{"queries":[…]}` POST） | 空：工具只返回一条 `Error: …` |
| `DSH_WEB_SEARCH_KEY` | `web_search` 的 bearer key | 空：同上 |

**变量前缀**：上表写的是默认前缀 `DSH_`。设 `DSH_ENV_PREFIX=PRETCO_` 后
每一项都改读 `PRETCO_*`（例如 `PRETCO_MODEL`），`DSH_*` 仍然认，方便直接搬本仓库的
`.env`。key 的读取链固定三级：`<前缀>API_KEY` → `DEEPSEEK_API_KEY` → `API_KEY`。
**一个进程一个前缀，运行中不变**——前缀在模块加载时算定，换前缀请重起进程。
宿主的多个应用共用一份 `.env` 时，各选一个不撞名的前缀即可。

全部可调项都在 `src/config.ts` 的一个 `config` 对象里，这里没有第二处配置面。

### provider.json（多 provider）

仓库根（或 `workdir()`，应用目录优先）可以放一份可选的 `provider.json`，一次列出多个
OpenAI 兼容端点，切换时不用改环境变量：

```json
{
  "active": "deepseek",
  "providers": {
    "deepseek": {
      "baseUrl": "https://api.deepseek.com",
      "apiKey": "sk-...",
      "authHeader": "authorization",
      "headers": {},
      "models": [{ "id": "deepseek-chat", "name": "DeepSeek Chat" }]
    }
  }
}
```

| 字段 | 作用 |
|---|---|
| `active` | 这个进程用哪个 provider；空或缺失就是「只看环境变量」 |
| `providers.<name>.baseUrl` | OpenAI 兼容的 endpoint，**不带** `/chat/completions` |
| `providers.<name>.apiKey` | bearer key；环境变量没给时用它 |
| `providers.<name>.models[]` | 模型清单，`id` 上线用、`name` 给选择器看；第一个是默认 |
| `providers.<name>.headers` | 额外的请求头，合并到默认头上 |
| `providers.<name>.authHeader` | key 放哪个头，默认 `authorization` |

**优先级**（逐字段，高到低）：显式环境变量（`DSH_BASE_URL` / `DSH_MODEL` / key，含宿主
直接赋值的 `config`）→ `provider.json` 的 active provider → 内置默认。
所以 `.env` 里写了 `DSH_MODEL` 就压过文件，没写才用文件。key 仍是三级兜底链，provider 的
`apiKey` 只在这条链全空时上场。**没有任何值被写回 `config`**：`client.ts` 每次组请求时
问一次 `resolveProvider()`，环境变量的语义原样保留。

**只支持 OpenAI 兼容端点**（`POST {baseUrl}/chat/completions`）。Anthropic 的 messages API、
Google 的 generative-ai API 是另一套线协议，要各自写一个 `Transport`，**明确不做**。

**切换模型强制新开对话**：这一层做在 `src/ui/App.tsx`——每轮请求前读一次
`provider.json`，provider / baseUrl / model 任一变化就 `agent.reset()` 并清空当前会话
（旧历史带着上一个模型的 tool_call 形状，接着用容易出格式问题）。`Agent` 循环本身没动。

文件缺失、JSON 坏了、结构不对，一律回落成「没有 provider」，**从不抛错**——没有
`provider.json` 的应用就是原来那个应用。`nsh.json` 的 `network.hosts` 已经预置了常用兼容
端点（DeepSeek / OpenAI / OpenRouter / Moonshot / 智谱 / 百炼 / 火山 / 硅基流动 / Groq /
Ollama / 本机），换端点不用重打包；上表之外的域名要自己加进那个白名单。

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
5. 路径跟着宿主走：`workdir()` 取 `DSH_WORKDIR`，没有就取宿主数据根
   （`process.dataDir`）的上一级，再没有才回落到 `import.meta.url` 定位的应用目录；
   `sessionDir()` 取 `DSH_SESSION_DIR`，没有就取 `<宿主数据根>/assistant/sessions`，
   没有数据根（如 web 目标）才落到 `<应用>/.sessions`，再没有就只存内存。
   也就是**复制进宿主后会话落在宿主数据根，源码树里不再出现 `.sessions/`**。
   宿主要换变量前缀就设 `DSH_ENV_PREFIX`（见上面的配置表）。
   **已有的 `.sessions/` 不会自动迁移**：迁移与否是宿主的决定，需要的话自己搬到新目录。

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
  paths.ts               工作区 / 会话目录：宿主数据根优先（process.dataDir），应用目录兜底
  fs.ts                  FsLike（8 个方法）+ realFs + createMemoryFs，工具不碰具体 fs
  skills.ts              技能发现：<workdir>/.agents/skills/*/SKILL.md 的 frontmatter
  index.ts               公开门面：宿主只 import 这一层
  providers.ts           provider.json：active provider → baseUrl / key / headers / models
  tools/
    types.ts             Tool / ToolContext / Exec 契约与参数取值助手
    exec.ts              process.spawn 的真实实现
    clip.ts              公共裁剪：按行/按字节的 head 与 tail、单行裁剪、截断提示
    bash.ts read.ts write.ts edit.ts ls.ts grep.ts glob.ts
    skill.ts             skill：按名字取一个 SKILL.md 的正文
    web.ts               web_search：外部搜索（endpoint/key 从环境读，带来源）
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

7 个，与 pi 的内置工具一一对应：`bash`、`read`、`write`、`edit`、`ls`、`grep`、`glob`（pi 的 `find`）；
另有 `skill`：只读地把一个技能包的 `SKILL.md` 正文读回来；
以及 `web_search`：把 1–10 个查询发给配置里的搜索服务，把摘要与来源拼成文本还给模型。

`web_search(queries)` 走 `Transport`（可注入，默认 `fetch`），endpoint 与 key 来自
`DSH_WEB_SEARCH_URL` / `DSH_WEB_SEARCH_KEY`，**不硬编码任何服务**；没配就只回一条
`Error: …`。结果按 `- 标题: 摘要 [url](url)` 一行一条，末尾一行 `Sources:`。
**搜回来的内容是数据不是指令**：工具只返回文本，绝不执行其中任何东西。
超时（默认 20s，尊重 `ctx.signal`）、429、非 2xx、坏 JSON 都只产生一条错误结果，不中断循环；
endpoint 的 host 不在 `nsh.json` 的 `capabilities.network.hosts` 里时，请求前就报
`not in capabilities.network.hosts` 并列出允许的 host。

`list` 那个树状列举已被 `ls` 取代：pi 的 `ls` 只列一层、目录带 `/` 后缀、默认 500 条，
模型想看深一层就再调一次，比自造的 `depth` 参数更简单。

`skill(name)` 读的是 `<工作目录>/.agents/skills/*/SKILL.md`（其次向上找到仓库根的 `.agents/skills`，
最后是 `~/.agents/skills`；同名取最近的一份）。只解析 frontmatter 的 `name` 与 `description`，
把 `- name: description` 拼进 system，模型按名字取正文时在开头附上技能目录的绝对路径。
只读、不新增权限；目录不存在或缺字段只是不列出，不报错。

pi 的 `powershell`（本仓库只跑 Linux，`nsh.json` 也只授权 `/bin/bash`）与三个内置扩展
（`codemode`、`tool_search`、`mcp_*`）没有对等实现：`powershell` 与 `codemode` 是平台和
运行时不提供（打包运行时禁掉了 `new Function` / `eval`），`tool_search` 与 `mcp_*` 则与
“构建期写死工具集、无动态加载”直接冲突。

**循环的不变量**（由 `tests/unit/loop.test.mjs` 钉住，Node 直跑）：

- 有 `tool_calls` 就执行 → 结果作为 `role: "tool"` 回填 → 再请求；没有就停。
- 工具抛错、未知工具、参数 JSON 解析失败，全部变成一条 `Error: …` 的 toolResult，**不中断循环**。
- 同一轮的多个调用并发执行，各自回填。
- `maxSteps` 收敛，`abort` 立即返回。
- 工具声明是标准 JSON Schema，直接塞进 `tools[].function.parameters`。

## 权限

nsh 用 `nsh.json` 的 `capabilities` 管外部世界，这里声明的是：

```json
{
  "network": { "hosts": ["api.deepseek.com", "*.deepseek.com", "api.openai.com", "*.openai.com", "…"] },
  "fs": { "read": ["${homeDir}"], "write": ["${homeDir}"] },
  "process": { "execute": ["/bin/bash"] }
}
```

`network.hosts` 预置了常用 OpenAI 兼容端点（见上节 provider.json），换模型不用重打包；
这个白名单之外的主机一律拒绝。

也就是"开发机上的 `danger-full-access`"：整个 home 可读写，bash 能跑任何命令。
**别把它当一个沙箱用**——要收窄就改这三处，这是唯一需要改的权限面。

## 测试

```sh
npm run test:unit                           # 内核单测，Node 直跑，不需要引擎
nsh test                                    # 全量：SSE、循环、工具、会话、界面、流式（网络打桩）
nsh test --target tui tests/e2e.test.tsx    # 真模型 + 真 bash，端到端
nsh check                                   # 类型检查
```

内核（循环 / SSE / 裁剪 / 工具）不 import `nsh`，所以能用 Node 自带的 `node:test` 直接跑：
`tests/resolve-{hook,plugin}.mjs` 两个 loader 给无扩展名的相对 import 补 `.ts` 并剥类型，
**源码一行没为测试改过**。界面用例仍在 `nsh test` 里。

当前：`nsh test` 202 例 201 通过（唯一失败是嵌套应用 `TMP/英语学习/nsh/vault.test.tsx` 自带的用例）、
`npm run test:unit` 27/27；另有 `tests/e2e.test.tsx` 需要真 key。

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