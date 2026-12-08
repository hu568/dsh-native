# 嵌入指南

把 dsh-native 的内核搬进另一个 nsh 应用。它不是 npm 包，nsh 应用的依赖就是源码，所以集成方式是复制。

## 复制什么

```mermaid
flowchart TD
    A["本仓库"] --> B["复制内核<br/>config model sse client agent<br/>session paths fs providers skills tools/"]
    A --> C["不要复制<br/>ui/ 与根 App.tsx"]
    B --> D["宿主的 nsh.json<br/>声明 network / fs / process"]
    D --> E["宿主自己写界面"]
```

最小集合（内核，不依赖界面）：

```
src/config.ts
src/model.ts
src/sse.ts
src/client.ts
src/agent.ts
src/session.ts
src/session-store.ts  # header + 段文件；唯一直接读写会话文件的模块
src/session-log.ts    # 事件模型与投影；不碰文件
src/paths.ts
src/fs.ts
src/providers.ts     # client.ts 无条件 import 它，所以是必需项
src/secrets.ts       # 同上：providers.ts 靠它解析 apiKeyEnv
src/secrets-file.ts  # 同上：引用落到 .credentials.yaml
src/skills.ts        # 可选：不用技能就不复制（只有 skill 工具与 UI 用到）
src/tools/           # 整个目录，或只挑要的工具（pwsh 工具要连 pwsh-exec.ts 一起拿）
```

`providers.ts` 看着可选，其实不是：`client.ts` 无条件 `import { loadProviders, resolveProvider }`。真要去掉它，得同时改 `client.ts` 的 `requestBody` / `requestTarget`，那就不是「复制」而是「改写」了。

`secrets.ts` 与 `secrets-file.ts` 跟着 `providers.ts` 一起走：前者是纯函数，后者只碰 `fs/promises`，都不 import nsh。宿主要换存储层，改 `secrets-file.ts` 一个文件即可，`providers.ts` 只通过 `loadSecrets()` 和它打交道。

复制完，宿主的 `nsh.json` 要声明同样三类能力：

```json
{
  "capabilities": {
    "network": { "hosts": ["api.deepseek.com", "*.deepseek.com"] },
    "fs": { "read": ["${homeDir}"], "write": ["${homeDir}"] },
    "process": { "execute": ["/bin/bash"] }
  }
}
```

不用 `bash` 与 `pwsh` 两个命令工具就不用 `process`；不用 `web_search` 就不用把搜索服务的域名加进去。

`process.env` 要按名申请执行器推导候选要读的那几个：`PATH`、`HOME`、`USERPROFILE`，Windows 上还有 `ProgramFiles`、`ProgramW6432`、`LOCALAPPDATA`、`SystemRoot`，以及 `DSH_SHELL`（想指定优先试哪个 shell 时）。缺了它们，Windows 上的 Git bash 与 PowerShell 7 绝对路径候选就不会出现，只剩裸名字。

跨平台时 `process.execute` 应当是一份**只写 POSIX 绝对路径与裸名字**的清单，运行时执行器取第一个真正能启动的（POSIX 上 `/bin/bash`，Windows 上回落到裸 `pwsh.exe` / `powershell.exe` / `bash`）：

```json
{
  "process": {
    "execute": ["/bin/bash", "bash", "sh", "pwsh", "pwsh.exe", "powershell", "powershell.exe"]
  }
}
```

nsh **精确匹配**命令：`/bin/bash` 和 `bash` 是两项不同的授权；裸命令由 nsh 通过宿主 `PATH` 解析。不要在这里混入某一平台的绝对路径：清单里只要有一条在当前系统上不是合法绝对路径（例如 Linux 上的 `C:\Program Files\...`），nsh 会把整个 `capabilities.process` 丢掉。Windows 的 Git bash / PowerShell 绝对路径因此留在本机清单里，而不是这份共享清单里。

`fs` 的根必须是绝对路径或宿主占位符，没有「当前目录」这种写法。`process.env` 列的是**额外**放行的变量：nsh 默认只给语言、终端能力这类展示元数据（`LANG`、`LC_*`、`TERM`），`PATH`、`HOME`、`USERPROFILE` 都不在其中，要由应用按名申请。

## 门面

`src/index.ts` 是唯一的公开面。宿主只 import 它，模块之间就还能自由搬家：

```mermaid
flowchart LR
    HOST["宿主应用"] --> FACADE["src/index.ts<br/>公开门面"]
    FACADE --> G1["循环<br/>Agent · runLoop · trimHistory"]
    FACADE --> G2["网络<br/>chat · Transport · readStream"]
    FACADE --> G3["配置<br/>config · loadEnvFile · PREFIX"]
    FACADE --> G4["路径<br/>workdir · sessionDir · setDataRoot"]
    FACADE --> G5["工具<br/>codingTools · specs · runTool"]
    FACADE --> G6["会话<br/>createFileStore · openSession · foldSession<br/>事件构造器"]
    FACADE --> G7["技能 / provider / 凭据"]
```

`tests/host.test.ts` 就是这条承诺的执行版本：它只用门面导出，一旦需要深引，说明门面有洞。

工具层的类型导出了 `Exec` / `ExecResult` / `PwshExec` / `PwshResult` / `Tool` / `ToolContext`。宿主要注入自己的 PowerShell 执行器，写一个 `(command, cwd, timeoutMs, signal?) => Promise<PwshResult>` 放进 `ToolContext.pwsh` 即可；`PwshResult` 比 `ExecResult` 多两个必填字段（`timedOut` / `aborted`）和一个 `executable`，因为 Windows 上「被我们停掉」与「命令自己失败」的退出码一模一样，只有实测事实能区分。

## 最小宿主

```tsx
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Agent, config } from "./src/index";
import type { AgentEvent } from "./src/index";

config.apiKey = "sk-...";           // 或 await loadEnvFile(dir)

export function Chat() {
  const lines = signal<string[]>([]);
  const agent = new Agent("你的人设", "/path/to/work");
  return (
    <View>
      <Input onSubmit={(e) => {
        void agent.run(e.text, (event: AgentEvent) => {
          if (event.type === "text") lines.update((l) => [...l, event.text]);
        });
      }} />
    </View>
  );
}
```

## 凭据：门面给的四个函数

宿主如果自己管 key，用它自己的存储；想用本仓库这一层，就这样接：

```ts
import { setRef, unsetRef, describeRef, setCredentialsPath } from "./src/index";

setCredentialsPath("/host/private/.credentials.yaml");  // 省略就跟着宿主数据根
await setRef("DEEPSEEK_API_KEY", userProvided);
const info = await describeRef("DEEPSEEK_API_KEY");     // 不含值
```

- `setRef` / `unsetRef` 只改文件里的一行，注释和其他 ref 都在。
- `loadSecrets()` 返回快照（含 warnings），每次 stat，mtime 或 size 变了才重读。
- `resolveSecret(ref, sources)` 是纯函数：宿主要用别处的存储，直接调它。
- `ProviderConfig.apiKeyEnv` 是接进循环的唯一开关。写了它，`resolveProvider()` 会在每请求解析，解析不到就报错，不会借用环境里的同名 key。

权限提醒：NSH 的 `fs` 没有 `chmod`，凭据文件落到 umask 决定的 mode（通常 0644）。想让宿主自己收紧，就在宿主启动时用宿主自己的能力设一次；本仓库只负责读时告警。

## 四个注入点

```mermaid
flowchart TD
    AG["new Agent(system, cwd, options)"]
    AG --> T["tools<br/>换工具集"]
    AG --> S["systemFor(messages)<br/>每请求重算人设"]
    AG --> F["fs<br/>换文件系统（FsLike 8 法）"]
    AG --> X["transport<br/>换 HTTP"]
    T --> T1["Agent 用 specs() 声明<br/>runToolOf() 执行"]
    S --> S1["同步函数，要读文件就提前 await"]
    F --> F1["工具通过 ctx.fs 拿到"]
    X --> X1["返回 AsyncIterable&lt;string&gt;"]
```

`AgentOptions` 就是宿主的四个旋钮，全部可选。

### tools：换工具集

```ts
import { codingTools } from "./src/index";

const agent = new Agent(system, cwd, {
  tools: [...codingTools, myDomainTool],   // 追加
});
```

或者完全自己给一组。`Agent` 会用 `specs(this.tools)` 声明它们，用 `runToolOf(this.tools, …)` 执行，不做名字校验以外的任何事。

### systemFor：动态人设

```ts
const agent = new Agent("你是学习助手", cwd, {
  systemFor: (messages) => [
    "你是学习助手。",
    "今天是 " + new Date().toISOString().slice(0, 10) + "。",
    "用户已答 " + answered + " 题。",
  ].join("\n"),
});
```

每次请求前都会调一次，不是每轮一次，所以里面可以放「此刻」的上下文，而不用重建 agent。

注意它是同步的：要在里面读文件系统，提前 `await` 好放进闭包（`ui/App.tsx` 的技能目录就是这么做的）。

### fs：换文件系统

```ts
import { createMemoryFs } from "./src/index";

const fs = createMemoryFs({ "/work/notes.md": "# 笔记" });
const agent = new Agent(system, "/work", { fs });
```

工具通过 `ctx.fs` 拿它。宿主可以给自己的存储层包一层 `FsLike`（8 个方法），工具的代码一行不用改。

### transport：换 HTTP

```ts
import type { Transport } from "./src/index";

const transport: Transport = {
  async stream(url, headers, body, signal) {
    // 返回一个 AsyncIterable<string>，每块是已解码的文本
    return mySseClient(url, headers, body, signal);
  },
};
const agent = new Agent(system, cwd, { transport });
```

这也是 Anthropic / Gemini 这类非 OpenAI 兼容端点唯一的接入方式：写一个把它们的响应翻译成 `data: {...}` 行的 `Transport`。

## 不用 Agent，只用循环

```ts
import { runLoop } from "./src/index";

const result = await runLoop({
  messages,
  specs: mySpecs,
  specsFor: () => mySpecs,                 // 可选：每请求重算声明
  runTool: (name, args) => myDispatch(name, args),
  chat: (messages, tools, onEvent) => myChat(messages, tools, onEvent),
  maxSteps: 20,
  onEvent: (event) => console.log(event),
  signal: controller.signal,
});
// result.reason: "stop" | "max_steps" | "aborted"
```

`runLoop` 不认识 `config`、不认识 `Transport`、不认识文件系统。它只要一份历史与几个回调（`RunLoopOptions` 共 8 个字段，6 个必填、2 个可选），是这一层最适合「嵌进已有系统」的形状。

## 会话

旧的记录级 API 不变：`save` 收一份全量 `SessionRecord`，存储层和已提交日志对齐后
**只追加增量**，已提交事件不会被重写。

```ts
import { createMemoryStore, newSessionId, titleFor } from "./src/index";

const store = createMemoryStore();                  // 或 createFileStore(dir)
await store.save({
  id: newSessionId(),
  title: titleFor(agent.messages),
  createdAt: Date.now(),
  updatedAt: Date.now(),
  messages: agent.messages.filter((m) => m.role !== "system"),
  usage: agent.usage,                               // 可选，新增
});
```

恢复：

```ts
agent.resume(record.messages, record.usage);   // usage 可选
```

`resume` 会丢掉存储里的 system、用当前的 system，跳过开头孤立的 tool 结果，
并把已存用量续到 `agent.usage` 上——否则下一轮保存的累计用量会小于已存值，
差量就永远追不回来。

### 事件层

想直接读日志、自己构造事件，用 `openSession`/`append` 与门面导出的事件工具：

```ts
import {
  createFileStore, openSession, append, foldSession, deriveStats,
  userMessage, assistantMessage, toolResult, usageEvent, titleSet,
  SESSION_FORMAT_VERSION,
} from "./src/index";

const store = createFileStore("/host/sessions");
const opened = await store.open(id);                // 或跟随配置目录的 openSession(id)
if (opened !== null) {
  const { header, events, view } = opened;          // header.version === SESSION_FORMAT_VERSION
  console.log(view.title, view.usage, deriveStats(view).turns);
}

await store.append(id, [
  userMessage("帮我看看这个报错"),
  assistantMessage("先读一下日志", [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }]),
  toolResult("c1", "文件不存在", true),
  usageEvent(120, 45),
  titleSet("排查报错"),
]);
```

导出的会话符号：

| 符号 | 说明 |
|---|---|
| `SESSION_FORMAT_VERSION` | 当前磁盘格式版本（1） |
| `SessionEvent` / `SessionEventInput` | 已提交事件 / 待写入事件 |
| `SessionHeader` / `SessionView` / `SessionStats` / `StoredSession` | header、投影视图、统计、`open` 的返回 |
| `SessionRecord` / `SessionSummary` / `SessionStore` / `SessionLogStore` | 旧记录、列表摘要、旧接口、事件层接口 |
| `openSession(id)` / `append(id, inputs)` | 跟随当前配置目录的事件层入口 |
| `createFileStore` / `createMemoryStore` / `store` | 存储实现与缓存 |
| `save` / `load` / `list` / `latest` / `newSessionId` / `titleFor` | 旧 API，语义不变 |
| `userMessage` / `assistantMessage` / `toolResult` / `usageEvent` / `titleSet` / `recovered` | 事件构造器（校验后返回 `SessionEventInput`） |
| `foldSession` | 事件 → `{ messages, title, usage }` 投影（纯函数） |
| `deriveMessages` / `deriveUsage` | 单独取消息历史 / 用量投影；`foldSession` 就是它们的组合 |
| `deriveStats` | 视图 → 消息计数 |
| `parseEvent` / `encodeEvent` | 单条事件的校验/解码与编码（一行 JSON ⇄ 一个事件） |
| `planRepair` | 事件 + 视图 → 待追加的收尾事件（`TOOL_OUTCOME_UNKNOWN`）；`open` 已自动调用 |

### 兼容与边界

- `createFileStore` / `createMemoryStore` 现在返回 `SessionLogStore`；它在结构上是
  旧 `SessionStore` 的超集，只实现四个方法的宿主代码不用改。
- `load(id)` 返回的 `SessionRecord` 多了可选 `usage`；旧记录没有这个字段。
- 旧 `<id>.json`（v0）在首次 `load`/`open` 时自动迁移成 `<id>/` + `log/`，成功后删除旧文件。
- 文件存储直接 `import fs/promises`，宿主 `nsh.json` 的 `capabilities.fs` 要放开读写；
  没有数据根、也不给目录时用 `createMemoryStore()`，重启即丢。
- 不承诺 `fsync` 级持久性：提交点是段文件与 header 的 `rename`，掉电语义由 nsh 运行时决定。
  跨进程并发写同一会话也没有锁。

## 路径

```mermaid
flowchart TD
    A["宿主什么都不设"] --> B["workdir(): dirname(dataDir) → appRoot → 家目录 → 空串"]
    A --> C["sessionDir(): &lt;data&gt;/assistant/sessions → &lt;app&gt;/.sessions → 内存"]
    A --> D["setDataRoot('/tmp/host-data')<br/>固定数据根（测试 / 无 process 权限）"]
    A --> E["config.workdir / config.sessionDir<br/>宿主自己管目录"]
```

每一级算出来是根（`/` 或盘根 `D:\`）就当成「没有这个目录」，交给下一级；`workdir()` 的最后一格是 `USERPROFILE` / `HOME`，再没有就是空串，由工具层落回进程目录。详见[会话与路径 · 根不是目录](./sessions-and-paths.md#根不是目录)。

## 变量前缀：多个宿主共用一份 .env

```sh
DSH_ENV_PREFIX=MYAPP_
```

之后每一项读 `MYAPP_*`，`DSH_*` 仍认，key 走 `MYAPP_API_KEY`、`DEEPSEEK_API_KEY`、`API_KEY` 三级。

前缀在模块加载时算定，所以要在 `process.env` 里先放好，或者提前 `loadEnvFile`。

## 复制进宿主后的行为变化

```mermaid
flowchart LR
    subgraph R["本仓库"]
        R1["workdir() = 应用目录"]
        R2["sessionDir() = <app>/.sessions"]
        R3["源码树里有 .sessions/"]
    end
    subgraph H["复制进桌面宿主"]
        H1["workdir() = dirname(dataDir)"]
        H2["sessionDir() = <dataDir>/assistant/sessions"]
        H3["源码树里不再出现 .sessions/"]
    end
    R1 --> H1
    R2 --> H2
    R3 --> H3
```

| 项目 | 本仓库里 | 复制进桌面宿主后 |
|---|---|---|
| `workdir()` | 应用目录 | 宿主数据根的上一级 |
| `sessionDir()` | `<app>/.sessions` | `<数据根>/assistant/sessions` |
| `provider.json` 位置 | 应用目录 | 应用目录优先，其次工作目录 |
| 技能搜索根 | workdir / repo / home | 同上，但 home 依赖宿主授权 |
| 源码树 | 有 `.sessions/` | 不再出现 |

已有的 `.sessions/` 不会自动搬。v0 的 `<id>.json` 可以直接拷到新目录，第一次
`load` 会迁移成 v1 目录；v1 会话已经是目录（`<id>/`），要整目录拷贝。

## 别做的事

- 别深引 `src/` 内部的模块。门面之外的路径不承诺稳定。
- 别指望它是沙箱。`nsh.json` 的 `capabilities` 是唯一的权限面；本仓库默认是「整个 home 可读写 + 清单里的 shell 与 PowerShell 能跑任何命令」。
- 别指望插件化。工具集是数组，加就是改代码，这是设计而非缺陷。
- 别在 `onEvent` 里抛错。那会终止整轮，变成 `done: error`。
