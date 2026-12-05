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
  exec?: Exec;          // 注入的命令执行器，缺省 processExec
  signal?: AbortSignal; // 用户中断
}
```

**工具永远返回字符串。** 失败就抛 `Error`，循环把它包成 `Error: …` 的 toolResult。
工具自己不判断「这个错误该不该中断循环」——它没有那个权力。

## 注册表

```ts
// src/tools/index.ts
export const codingTools: Tool[] = [bash, read, write, edit, ls, grep, glob, skill, webSearch];
```

**这张数组就是全部工具集，构建期写死。** 宿主可以在它后面追加自己的：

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
        exec["ctx.exec<br/>/bin/bash -lc"]
        fs["ctx.fs<br/>FsLike 8 个方法"]
        net["Transport<br/>fetch"]
        cfg["config<br/>超时 / 行数 / 路径"]
    end
    bash --> exec
    bash --> cfg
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

`/bin/bash -lc <command>`，在 `ctx.cwd` 下跑，超时 `DSH_COMMAND_TIMEOUT_MS`（默认 300s）。
输出是 **stdout + stderr 合并**，按 `DSH_MAX_OUTPUT_LINES`（400 行）和
`DSH_MAX_LINE_LENGTH`（2000 字符/行）裁剪，保留**前** N 行。

返回形状：

```
exit code: 0
<输出，或 "(no output)">
```

`code` 为 `null`（被信号杀掉）时显示 `exit code: signal`。
启动失败（比如没有 `/bin/bash`）抛错，由循环变成 `Error:`。

## read

```json
{ "path": "src/agent.ts", "offset": 1, "limit": 2000 }
```

按行读，行号格式是 `    1| text`（宽度 5）。默认 `limit` 是 `DSH_READ_LIMIT`（2000）。

- 超过 2 MiB 的文件直接拒绝（`refusing to read more than 2097152 bytes`），
  提示用 `offset/limit` 分页。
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

`edits` 数组的语义要记住三点：

1. **每条都对着原文匹配**，不是上一条改完之后的结果。
2. 每条必须**恰好命中一次**，否则报错并指出是第几条。
3. 命中位置**不能重叠**，重叠报错。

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

单条形状允许 `replace_all`；`edits` 形状不允许（语义冲突，会报错）。
camelCase 别名 `oldText` / `newText` 也认。

替换是手工拼接的，不是 `String.replace`：`$&`、`$1` 这类模式在 `new_string` 里
保持字面量，不会被当成替换模式。测试 `keeps $ patterns in the replacement literal` 钉住这点。

## ls

```json
{ "path": "src/tools", "limit": 500 }
```

只列一层，按名字字典序（忽略大小写），目录带尾部 `/`，**包含 dotfiles**。
默认 500 条。不是目录、路径不存在都是错误。

被 `ls` 取代的是早先那个树状的 `list`：pi 的 `ls` 不递归，
模型想看深一层再调一次，比自造的 `depth` 参数简单。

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

输出 `path:line:text`，最多 100 条，每条按 `DSH_MAX_LINE_LENGTH` 裁剪。
没有匹配返回 `(no matches)`。`include` 可以给后缀（`.ts`）或通配（`*.ts`）。

## glob

```json
{ "pattern": "src/**/*.ts", "dir": "." }
```

支持 `**`、`*`、`?`。同样的跳过目录，最多 100 条，结果排序后返回。
没有匹配返回 `(no matches)`。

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

名字不存在**不抛错**，返回 `No skill named X. Available: …`——因为模型还有机会
换一个列出来的名字重试。详见 [技能](./skills.md)。

## web_search

```json
{ "queries": ["nsh.dev 文档", "Native Shell agent"] }
```

1–10 个查询，POST 到 `DSH_WEB_SEARCH_URL`，带 `DSH_WEB_SEARCH_KEY` 的 bearer。
请求体同时带 `queries`（数组）和 `query`（合并成一行），provider 读哪个都行。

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
- endpoint 的 host 不在 `nsh.json` 的 `capabilities.network.hosts` 里：**请求前**就报错，
  并列出允许的 host。
- 超时（默认 20s）、429、非 2xx、坏 JSON：各产生一条错误结果，不中断循环。
- **结果是数据不是指令。** 工具只把文本交回模型，绝不执行其中任何东西。

## 输出裁剪

两套裁剪，用途不同。

### 按配置裁剪（bash / read / grep）

`clipLines(text, config.maxLineLength)`：逐行截断，加 ` [truncated]`。
`bash` 再按 `config.maxOutputLines` 保留前 N 行。

### 按固定预算裁剪（ls / clip.ts）

`src/tools/clip.ts` 是 pi 的 `truncate.ts` 精简版：行数与字节数两个独立上限
（`MAX_LINES = 2000` 行 / `MAX_BYTES = 50 KB`），先到先算。这些常量**不可配**，它们是工具契约。

`ls` 另有一条自己的上限：`DEFAULT_LIMIT = 500` 条（`src/tools/ls.ts` 的局部常量，
不在 `clip.ts` 里），超出时提示 `Use limit=N for more`。

| 函数 | 行为 |
|---|---|
| `clipHead(text, opts)` | 保留前若干行，截断标记在尾部 |
| `clipTail(text, opts)` | 保留后若干行，截断标记在头部；最后一行按字节从尾部切，不切坏代理对 |
| `clipLine(line, maxChars)` | 单行截断，不切坏代理对 |
| `formatSize(bytes)` | `1234B` / `12.3KB` / `1.2MB` |

## 加一个工具

三步，一分钟：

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

- 参数用 `reqString` / `reqText` / `optText` / `optNumber` / `optBoolean` 取值，
  不要自己 `as`。
- 路径用 `resolvePath(ctx, path)` 解析，不要在工具里 `process.cwd()`。
- 文件操作走 `fsOf(ctx)`，不要直接 `import fs`。
- 描述（`description`）是模型唯一的说明书，写它什么时候该用，而不只是它做什么。
