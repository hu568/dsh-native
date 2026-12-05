# 嵌入指南

把 dsh-native 的内核搬进另一个 nsh 应用。它不是 npm 包——nsh 应用的依赖就是源码，
所以集成方式是**复制**。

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
src/paths.ts
src/fs.ts
src/providers.ts     # client.ts 无条件 import 它，所以是必需项
src/secrets.ts       # 同上：providers.ts 靠它解析 apiKeyEnv
src/secrets-file.ts  # 同上：引用落到 .credentials.yaml
src/skills.ts        # 可选：不用技能就不复制（只有 skill 工具与 UI 用到）
src/tools/           # 整个目录，或只挑要的工具
```

`providers.ts` 看着可选，其实不是：`client.ts` 无条件
`import { loadProviders, resolveProvider }`。真要去掉它，得同时改 `client.ts` 的
`requestBody` / `requestTarget` —— 那就不是「复制」而是「改写」了。

`secrets.ts` / `secrets-file.ts` 跟着 `providers.ts` 一起走：前者是纯函数，
后者只碰 `fs/promises`，都不 import nsh。宿主要换存储层，改 `secrets-file.ts`
一个文件即可——`providers.ts` 只通过 `loadSecrets()` 和它打交道。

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

不用 `bash` 工具就不用 `process`；不用 `web_search` 就不用把搜索服务的域名加进去。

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
    FACADE --> G6["会话<br/>createFileStore · save · list"]
    FACADE --> G7["技能 / provider / 凭据"]
```

`tests/host.test.ts` 就是这条承诺的执行版本：它只用门面导出，一旦需要深引，
说明门面有洞。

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
- `loadSecrets()` 返回快照（含 warnings），每次 stat，mtime/size 变了才重读。
- `resolveSecret(ref, sources)` 是纯函数：宿主要用别处的存储，直接调它。
- `ProviderConfig.apiKeyEnv` 是接进循环的唯一开关：写了它，`resolveProvider()`
  会在每请求解析，解析不到就报错，不会借用环境里的同名 key。

权限提醒：NSH 的 `fs` 没有 `chmod`，凭据文件落到 umask 决定的 mode（通常 0644）。
想让宿主自己收紧，就在宿主启动时用宿主自己的能力设一次；本仓库只负责读时告警。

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

### `tools` —— 换工具集

```ts
import { codingTools } from "./src/index";

const agent = new Agent(system, cwd, {
  tools: [...codingTools, myDomainTool],   // 追加
});
```

或者完全自己给一组。`Agent` 会用 `specs(this.tools)` 声明它们，
用 `runToolOf(this.tools, …)` 执行——**不做名字校验以外的任何事**。

### `systemFor` —— 动态人设

```ts
const agent = new Agent("你是学习助手", cwd, {
  systemFor: (messages) => [
    "你是学习助手。",
    "今天是 " + new Date().toISOString().slice(0, 10) + "。",
    "用户已答 " + answered + " 题。",
  ].join("\n"),
});
```

**每次请求前都会调一次**（不是每轮一次），所以里面可以放「此刻」的上下文，
而不用重建 agent。

注意它是同步的：要在里面读文件系统，提前 `await` 好放进闭包（`ui/App.tsx` 的
技能目录就是这么做的）。

### `fs` —— 换文件系统

```ts
import { createMemoryFs } from "./src/index";

const fs = createMemoryFs({ "/work/notes.md": "# 笔记" });
const agent = new Agent(system, "/work", { fs });
```

工具通过 `ctx.fs` 拿它。宿主可以给自己的存储层包一层 `FsLike`（8 个方法），
工具的代码一行不用改。

### `transport` —— 换 HTTP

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

这也是 Anthropic / Gemini 这类非 OpenAI 兼容端点唯一的接入方式：
写一个把它们的响应翻译成 `data: {...}` 行的 `Transport`。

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

`runLoop` 不认识 `config`、不认识 `Transport`、不认识文件系统。
它只要一份历史与几个回调（`RunLoopOptions` 共 8 个字段，6 个必填、2 个可选），
是这一层最适合「嵌进已有系统」的形状。

## 会话

```ts
import { createMemoryStore, newSessionId, titleFor } from "./src/index";

const store = createMemoryStore();                  // 或 createFileStore(dir)
await store.save({
  id: newSessionId(),
  title: titleFor(agent.messages),
  createdAt: Date.now(),
  updatedAt: Date.now(),
  messages: agent.messages.filter((m) => m.role !== "system"),
});
```

恢复：

```ts
agent.resume(record.messages);
```

`resume` 会**丢掉存储里的 system**、用当前的 system，并跳过开头孤立的 tool 结果。

## 路径

```mermaid
flowchart TD
    A["宿主什么都不设"] --> B["workdir(): dirname(dataDir) → appRoot → /"]
    A --> C["sessionDir(): <data>/assistant/sessions → <app>/.sessions → 内存"]
    A --> D["setDataRoot('/tmp/host-data')<br/>固定数据根（测试 / 无 process 权限）"]
    A --> E["config.workdir / config.sessionDir<br/>宿主自己管目录"]
```

## 变量前缀：多个宿主共用一份 .env

```sh
DSH_ENV_PREFIX=MYAPP_
```

之后每一项读 `MYAPP_*`，`DSH_*` 仍认，key 走
`MYAPP_API_KEY → DEEPSEEK_API_KEY → API_KEY`。

**前缀在模块加载时算定**，所以要在 `process.env` 里先放好（或者提前 `loadEnvFile`）。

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
| 源码树 | 有 `.sessions/` | **不再出现** |

**已有的 `.sessions/` 不会自动迁移。** 迁移与否是宿主的决定——
把 `*.json` 拷到新目录就行，格式一样。

## 别做的事

- **别深引 `src/` 内部的模块。** 门面之外的路径不承诺稳定。
- **别指望它是沙箱。** `nsh.json` 的 `capabilities` 是唯一的权限面；
  本仓库默认是「整个 home 可读写 + bash 能跑任何命令」。
- **别指望插件化。** 工具集是数组，加就是改代码，这是设计而非缺陷。
- **别在 `onEvent` 里抛错。** 那会终止整轮（变成 `done: error`）。
