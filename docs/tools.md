# 工具系统

## 契约

一个工具就是四样东西，没有注册、没有生命周期、没有依赖注入容器：

```ts
// src/tools/types.ts
export interface Tool {
  name: string;
  description: string;
  parameters: ToolParameters;     // 标准 JSON Schema，直接进 tools[].function.parameters
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

export interface ToolContext {
  cwd: string;          // 相对路径的基准
  fs?: FsLike;          // 注入的文件系统，缺省 realFs
  exec?: Exec;          // 注入的 shell 执行器，缺省 processExec
  pwsh?: PwshExec;      // 注入的 PowerShell 执行器，缺省 processPwsh
  signal?: AbortSignal; // 用户中断
}
```

工具永远返回字符串。失败就抛 `Error`，循环把它包成 `Error: …` 的 toolResult。工具自己不判断「这个错误该不该中断循环」，它没有那个权力。

## 注册表

```ts
// src/tools/index.ts
export const codingTools: Tool[] = [bash, pwsh, read, write, edit, ls, grep, glob, skill, webSearch];
```

这张数组就是全部工具集，构建期写死。宿主可以在它后面追加自己的：

```ts
import { codingTools, Agent } from "./src/index";
const agent = new Agent(system, cwd, { tools: [...codingTools, myTool] });
```

配套的三个函数：

| 函数 | 作用 |
|---|---|
| `specs(available?)` | 把 `Tool[]` 转成 chat API 要的 `ToolSpec[]` |
| `runToolOf(available, name, args, ctx)` | 按名字跑一个，未知名字抛错 |
| `runTool(name, args, ctx)` | 同上，用应用自己的注册表 |

## 工具全景

```mermaid
flowchart TB
    subgraph REG["codingTools（构建期数组）"]
        bash["bash<br/>跑命令，返回退出码 + 输出"]
        pwsh["pwsh<br/>跑 PowerShell，同一形状"]
        read["read<br/>按行读，带行号"]
        write["write<br/>整文件覆盖"]
        edit["edit<br/>精确替换"]
        ls["ls<br/>只列一层"]
        grep["grep<br/>搜内容"]
        glob["glob<br/>按模式找文件"]
        skill["skill<br/>取 SKILL.md 正文"]
        web["web_search<br/>外部搜索"]
    end
    subgraph IO["依赖的注入点"]
        exec["ctx.exec<br/>第一个能启动的 shell"]
        pwshexec["ctx.pwsh<br/>pwsh -Command"]
        fs["ctx.fs<br/>FsLike 8 个方法"]
        net["Transport<br/>fetch"]
        cfg["config<br/>超时 / 行数 / 路径"]
    end
    bash --> exec
    bash --> cfg
    pwsh --> pwshexec
    pwsh --> cfg
    read --> fs
    read --> cfg
    write --> fs
    edit --> fs
    ls --> fs
    grep --> fs
    grep --> exec
    glob --> fs
    skill --> fs
    web --> net
    web --> cfg
```

## bash

```json
{ "command": "npm test" }
```

用 `-lc <command>` 在 `ctx.cwd` 下跑，超时 `DSH_COMMAND_TIMEOUT_MS`（默认 300s）。**用哪个 shell 由宿主决定**：候选链是 `DSH_SHELL` → 平台推导（POSIX 上 `/bin/bash`；Windows 上是 Git for Windows 的安装位置，由 `%ProgramFiles%` / `%ProgramW6432%` / `%LOCALAPPDATA%` 推导，不写死某台机器的路径）→ 裸名字 `bash`（POSIX 再加 `sh`），取第一个真正能启动的并记住它；一个都没授权时，错误文本直接指向 `nsh.json` 的 `capabilities.process.execute`。Windows 上通常没有 bash，那种情况下用 `pwsh` 工具。`DSH_SHELL` 必须是宿主放行的变量（`capabilities.process.env`）；DeepSeek Harness 导出的标记值 `1` 会被忽略。

输出是 stdout 与 stderr 合并，按 `DSH_MAX_OUTPUT_LINES`（400 行）和 `DSH_MAX_LINE_LENGTH`（2000 字符/行）裁剪，保留前 N 行。

返回形状：

```
exit code: 0
<输出，或 "(no output)">
```

被我们停掉的命令显示 `exit code: signal`，并在其后追加 `[timed out after Nms]` 或 `[stopped: interrupted before the command exited]`。这个判定不看退出码：Windows 把强杀报成退出码 1、没有信号，和命令自己 `exit 1` 长得一样，所以靠执行器实测的 `timedOut` / `aborted` 区分。启动失败（一个 shell 都起不来）抛错，由循环变成 `Error:`。

## pwsh

```json
{ "command": "Get-ChildItem", "workdir": "src", "timeoutMs": 60000 }
```

与 bash 是同一件事，换了一门语言：每次调用都是全新的 `pwsh -NoLogo -NoProfile -NonInteractive -Command <command>`，命令字符串作为单个 argv 元素交给 PowerShell 自己解析，没有中间的 shell 引号层，`C:\...` 原样通过。命令之间的状态（变量、当前目录、模块）不残留；要换目录请给 `workdir`。

返回形状与 bash 相同，第一行永远是退出码：

```
exit code: 0
<stdout，或 "(no output)">
```

stderr 非空时以 `[stderr]` 分段接在 stdout 之后，不合并成一段——模型要能分清哪句是输出、哪句是报错。

### 选哪个 PowerShell

Windows 上的可执行文件是运行时问题，不是常量：机器上可能只有 PowerShell 7、只有 Microsoft Store 版，或只有 Windows PowerShell 5.1。候选顺序（`candidatePwshPaths(env, configured, platform)`，环境变量的纯函数；非 Windows 上只有裸 `pwsh`）：

1. 显式配置的路径（给定时它就是全部，不再往下试）
2. `%ProgramFiles%\PowerShell\7\pwsh.exe`
3. `%PATH%` 里每个目录下的 `pwsh.exe`（去重，剥掉 `setx` 留下的引号）
4. `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`（5.1 兜底）
5. 裸 `pwsh.exe`
6. 裸 `powershell.exe`

最后两条是给跨平台清单留的：共享的 `nsh.json` 不能写 Windows 绝对路径（Linux 上只要有一条不是绝对路径，nsh 会丢掉整个 `capabilities.process`），所以绝对候选被拒之后必须回落到裸名字，由 nsh 经宿主 `PATH` 解析。

```mermaid
flowchart TD
    A["candidatePwshPaths(env)<br/>显式配置，或 7 → PATH → 5.1 → 裸名字"] --> B["按顺序取下一个候选"]
    B --> C["spawn -NoLogo -NoProfile -NonInteractive -Command"]
    C --> D{"启动抛错?"}
    D -->|是| E{"还有候选?"}
    D -->|否| F{"带 error 且零输出?<br/>（超时不算）"}
    F -->|是| E
    F -->|否| OK["记住它，后续调用先试它"]
    E -->|有| B
    E -->|没有| X["抛错：没有可用的 PowerShell"]
```

第二条判定是实测来的：Microsoft Store 装法给的是一个 App Execution Alias，文件探测得到、`CreateProcess` 起不来（os error 1920），所以「文件存在就当能用」在 nsh 下不够。**能启动才算数**，第一个真正跑起来的候选被记住，与 `exec.ts` 的 `chosen` 同一思路；记住的那个日后消失（PowerShell 被卸载、Store 包被换掉）时退回完整候选表，不让一条死缓存让整段会话永久失败。

判定「启动失败」的条件是三条同时成立：退出报告带 `error`、不是 `ETIMEDOUT`、stdout 与 stderr 都是空的。打印过东西再失败的命令是命令的失败，它的输出归模型。

nsh 只接受绝对路径的 `cwd`，所以执行器先拒绝相对路径，免得引擎的「没有权限」和候选顺延混在一起；已经中止的调用一个进程都不起。

### 超时与中断

Windows 报不出「被信号杀掉」：我们 kill 掉的进程以 **退出码 1、`signal: null`** 结束，和命令自己 `exit 1` 长得一模一样。超时则由引擎在退出报告里带 `errorCode: "ETIMEDOUT"`。

所以判定不靠退出码，靠我们自己实测的事实（`PwshResult` 的 `timedOut` / `aborted`）：

| 情形 | 第一行 | 追加标记 |
|---|---|---|
| 命令自己结束 | `exit code: <真实退出码>` | 无 |
| 到点被杀 | `exit code: signal` | `[timed out after Nms]` |
| 用户中断 | `exit code: signal` | `[stopped: interrupted before the command exited]` |

中断时**不抛错**，返回带标记的结果行——与 bash 一致（两者都靠 `timedOut` / `aborted` 判定，`tests/abort.test.ts` 与 `tests/bash.test.ts` 钉的是「被停掉」这件事，而不是某个平台的退出码），模型至少还能看到命令已经打印出来的部分。启动失败（一个候选都起不来）才抛，由循环变成 `Error:`。

### 输出编码

每条命令前面都拼一次 UTF-8 固定：

```powershell
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); 
```

引擎按 UTF-8 解码字节，而 Windows PowerShell 5.1 默认写控制台/OEM 代码页，中文输出不加这句就是乱码（`tests/pwsh.test.ts` 钉住 argv 里带着它）。preamble 用 `; ` 串在第 1 行，PowerShell 报错的行号才不会偏移；同一条文本不会被拼第二次。

面向模型的环境也在这里给（`NO_COLOR=1`、`PAGER=cat`、`GIT_PAGER=cat`）：nsh 的 `spawn` 不接受 `env`，所以在会话里赋值，效果对命令自己启动的子进程一样。没有 `TERM=dumb`——那是 POSIX 概念，pwsh 不读。

### 已知限制

- 命令以 harness 进程自身的权限运行，本执行器不做隔离；权限只在 `nsh.json` 的 `capabilities` 一处。
- 没有持久 shell 或 PTY：每次调用都是一棵新进程树。
- `param(...)`、`#requires`、`using` 必须位于脚本最顶部，所以以它们开头的命令在 preamble 下跑不了——`param(...)` 请包进 `& { … }`。
- 5.1 下的非 ASCII **stdin** 可能被错误解码：preamble 只固定输出编码。

## read

```json
{ "path": "src/agent.ts", "offset": 1, "limit": 2000 }
```

按行读，行号格式是 `    1| text`（宽度 5）。默认 `limit` 是 `DSH_READ_LIMIT`（2000）。

- 超过 2 MiB 的文件直接拒绝（`refusing to read more than 2097152 bytes`），提示用 `offset` / `limit` 分页。
- 单行超长按 `DSH_MAX_LINE_LENGTH` 裁剪，加 ` [truncated]`。
- 截断时末尾追加 `[truncated: showing lines a-b of total]`。
- 空文件返回 `(empty file)`。

## write

```json
{ "path": "docs/new.md", "content": "…全文…" }
```

整文件覆盖，自动 `mkdir -p` 父目录。返回 `wrote N bytes to <绝对路径>`。

## edit

两种形状，二选一：

```json
{ "path": "a.ts", "old_string": "旧", "new_string": "新", "replace_all": false }
```

```json
{ "path": "a.ts", "edits": [
  { "old_string": "旧1", "new_string": "新1" },
  { "old_string": "旧2", "new_string": "新2" }
] }
```

`edits` 数组的语义有三点：

1. 每条都对着原文匹配，不是上一条改完之后的结果。
2. 每条必须恰好命中一次，否则报错并指出是第几条。
3. 命中位置不能重叠，重叠报错。

```mermaid
flowchart LR
    IN["原文 text"] --> PLACE["每条 edits 在原文里定位"]
    PLACE --> C1{"命中 0 次?"}
    C1 -->|是| E1["报错：第 n 条找不到"]
    C1 -->|否| C2{"命中 >1 次?"}
    C2 -->|是| E2["报错：第 n 条不唯一"]
    C2 -->|否| SORT["按位置排序"]
    SORT --> C3{"有重叠?"}
    C3 -->|是| E3["报错：第 a 与第 b 条重叠"]
    C3 -->|否| SPLICE["一次 splice 出结果"]
```

单条形状允许 `replace_all`，`edits` 形状不允许（语义冲突，会报错）。camelCase 别名 `oldText` / `newText` 也认。

替换是手工拼接的，不是 `String.replace`：`$&`、`$1` 这类模式在 `new_string` 里保持字面量，不会被当成替换模式。测试 `keeps $ patterns in the replacement literal` 钉住这点。

## ls

```json
{ "path": "src/tools", "limit": 500 }
```

只列一层，按名字字典序（忽略大小写），目录带尾部 `/`，包含 dotfiles。默认 500 条。不是目录、路径不存在都是错误。

早先那个树状的 `list` 被 `ls` 取代了：pi 的 `ls` 不递归，模型想看深一层再调一次，比自造的 `depth` 参数简单。

## grep

```json
{ "pattern": "runLoop", "path": "src", "include": ".ts" }
```

优先用系统的 `grep -rn`（有的话），拿不到就退回纯 JS 递归遍历。

```mermaid
flowchart TD
    A["grep(pattern, path, include)"] --> B["process.run('grep', ...)"]
    B --> C{"退出码"}
    C -->|0| D["capLines(stdout)"]
    C -->|1| E["(no matches)"]
    C -->|其他 / 抛错| F["纯 JS 递归遍历<br/>searchTree()"]
    F --> G["跳过 node_modules .git .nsh<br/>target dist build"]
    G --> H["逐文件逐行 new RegExp 测试"]
    H --> D
```

输出 `path:line:text`，最多 100 条，每条按 `DSH_MAX_LINE_LENGTH` 裁剪。没有匹配返回 `(no matches)`。`include` 可以给后缀（`.ts`）或通配（`*.ts`）。

## glob

```json
{ "pattern": "src/**/*.ts", "dir": "." }
```

支持 `**`、`*`、`?`。跳过目录与 grep 相同，最多 100 条，结果排序后返回。没有匹配返回 `(no matches)`。

## skill

```json
{ "name": "my-skill" }
```

按名字取一个技能。正文前面附三行：

```
Skill: <name>
Directory: <技能目录绝对路径>
Skill file: <SKILL.md 绝对路径>
```

名字不存在不抛错，返回 `No skill named X. Available: …`，因为模型还有机会换一个列出来的名字重试。详见[技能](./skills.md)。

## web_search

```json
{ "queries": ["nsh.dev 文档", "Native Shell agent"] }
```

接受 1 到 10 个查询，POST 到 `DSH_WEB_SEARCH_URL`，带 `DSH_WEB_SEARCH_KEY` 的 bearer。请求体同时带 `queries`（数组）和 `query`（合并成一行），provider 读哪个都行。

返回形状：

```
Web search results for: q1 | q2

Answer: <可选摘要>

- 标题: 摘要 [url](url)
- 标题: 摘要 [url](url)

Sources: [标题](url) · [标题](url)
```

```mermaid
flowchart TD
    A["readQueries(args)<br/>1–10 个，去空"] --> B{"endpoint 配了吗?"}
    B -->|否| E1["Error: no web search endpoint"]
    B -->|是| C{"key 配了吗?"}
    C -->|否| E2["Error: no web search key"]
    C -->|是| D{"host 在<br/>capabilities.network.hosts?"}
    D -->|否| E3["Error: host 不在白名单<br/>（请求前就报错）"]
    D -->|是| F["POST，带 deadline 20s"]
    F --> G{"结果"}
    G -->|2xx + 好 JSON| H["format(answer, hits)"]
    G -->|超时 / 429 / 非 2xx / 坏 JSON| E4["一条 Error 结果"]
```

行为边界：

- 没配 endpoint 或 key：抛一条明确的 `no web search endpoint: set DSH_WEB_SEARCH_URL in .env`。
- endpoint 的 host 不在 `nsh.json` 的 `capabilities.network.hosts` 里：请求前就报错，并列出允许的 host。
- 超时（默认 20s）、429、非 2xx、坏 JSON：各产生一条错误结果，不中断循环。
- 结果是数据不是指令。工具只把文本交回模型，不执行其中任何东西。

## 输出裁剪

两套裁剪，用途不同。

### 按配置裁剪（bash / pwsh / read / grep）

`clipLines(text, config.maxLineLength)` 逐行截断，加 ` [truncated]`。`bash` 与 `pwsh` 再按 `config.maxOutputLines` 保留前 N 行。

### 按固定预算裁剪（ls / clip.ts）

`src/tools/clip.ts` 是 pi 的 `truncate.ts` 精简版：行数与字节数两个独立上限（`MAX_LINES = 2000` 行 / `MAX_BYTES = 50 KB`），先到先算。这些常量不可配，它们是工具契约。

`ls` 另有一条自己的上限：`DEFAULT_LIMIT = 500` 条（`src/tools/ls.ts` 的局部常量，不在 `clip.ts` 里），超出时提示 `Use limit=N for more`。

| 函数 | 行为 |
|---|---|
| `clipHead(text, opts)` | 保留前若干行，截断标记在尾部 |
| `clipTail(text, opts)` | 保留后若干行，截断标记在头部；最后一行按字节从尾部切，不切坏代理对 |
| `clipLine(line, maxChars)` | 单行截断，不切坏代理对 |
| `formatSize(bytes)` | `1234B` / `12.3KB` / `1.2MB` |

## 加一个工具

```mermaid
flowchart LR
    A["src/tools/my_tool.ts<br/>实现 Tool 接口"] --> B["src/tools/index.ts<br/>加进数组"]
    B --> C["tests/<br/>补用例（用 createMemoryFs）"]
    C --> D["docs/tools.md<br/>补一节"]
```

```ts
// 1. 新建 src/tools/my_tool.ts
import { reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

export const myTool: Tool = {
  name: "my_tool",
  description: "一句话说清它做什么，以及什么时候该用。",
  parameters: {
    type: "object",
    properties: { target: { type: "string", description: "要做的事的目标。" } },
    required: ["target"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const target = resolvePath(ctx, reqString(args, "target"));
    return "did something to " + target;
  },
};
```

2. 在 `src/tools/index.ts` 的数组里加一项。
3. 补 `tests/` 用例；如果它碰文件系统，用 `createMemoryFs` 铺一份树。

约定：

- 参数用 `reqString` / `reqText` / `optText` / `optNumber` / `optBoolean` 取值，不要自己 `as`。
- 路径用 `resolvePath(ctx, path)` 解析，不要在工具里 `process.cwd()`。
- 文件操作走 `fsOf(ctx)`，不要直接 `import fs`。
- 描述（`description`）是模型唯一的说明书，写它什么时候该用，而不只是它做什么。
