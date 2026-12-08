# 配置与 provider

## 一个 config 对象

所有可调项都在 `src/config.ts` 的 `config` 里，这里没有第二处配置面：

```ts
import { config, refreshConfig } from "./src/config";
```

`config` 在模块加载时从环境构建一次。`refreshConfig()` 重新读一遍并原地赋值，对象引用不变，所以别处持有的 `config` 也是最新的。

## 配置从哪来

```mermaid
flowchart TD
    A["process.env<br/>（宿主授予的变量）"] --> M["mergedEnv()"]
    B[".env<br/>（loadEnvFile 读到的）"] --> M
    M --> C{".env 里有非空值?"}
    C -->|"有：.env 覆盖宿主"| L["用 .env 的值"]
    C -->|"没有，或只有空串"| K["保留宿主值"]
    K --> P["envPrefix() → PREFIX<br/>（模块加载时算一次）"]
    L --> P
    P --> R["resolveConfig(PREFIX, env)<br/>纯函数"]
    R --> X["config 对象"]
    X -.->|"refreshConfig()"| R
```

## 环境变量全表

下表写的是默认前缀 `DSH_`。

| 变量 | 作用 | 默认 |
|---|---|---|
| `DEEPSEEK_API_KEY` | key 的兜底名 | — |
| `DSH_MODEL` | 模型 | `deepseek-flash` |
| `DSH_PROVIDER` | 用 `provider.json` 的哪个条目；空则跟它的 `active` | 空 |
| `DSH_BASE_URL` | OpenAI 兼容 endpoint | `https://api.deepseek.com` |
| `DSH_SYSTEM_PROMPT` | 人设 | 一句软件工程师 |
| `DSH_MAX_TOKENS` | 单次回复上限 | `8192` |
| `DSH_TEMPERATURE` | 采样温度 | `0.3` |
| `DSH_WORKDIR` | 工具的工作目录 | 宿主数据根的上一级 |
| `DSH_SESSION_DIR` | 会话目录 | `<数据根>/assistant/sessions` |
| `DSH_ENV_PREFIX` | 这一进程的变量前缀 | `DSH_` |
| `DSH_MAX_STEPS` | 一轮最多几次模型请求 | `40` |
| `DSH_SHELL` | 命令执行器**优先尝试**的那个 shell（名字或绝对路径）；不在 `capabilities.process.execute` 里照样失败 | 空（按平台推导） |
| `DSH_COMMAND_TIMEOUT_MS` | `bash` 超时 | `300000` |
| `DSH_MAX_OUTPUT_LINES` | 工具输出最多保留几行 | `400` |
| `DSH_MAX_LINE_LENGTH` | 单行最多保留几个字符 | `2000` |
| `DSH_READ_LIMIT` | `read` 默认读几行 | `2000` |
| `DSH_HISTORY_LIMIT` | 历史最多保留几条消息 | `200` |
| `DSH_RETRY_LIMIT` | 请求级重试次数 | `2` |
| `DSH_RETRY_DELAY_MS` | 重试退避基数 | `800` |
| `DSH_WEB_SEARCH_URL` | `web_search` 的 endpoint | 空 |
| `DSH_WEB_SEARCH_KEY` | `web_search` 的 bearer key | 空 |
| `DSH_API_KEY` | 默认前缀下的 key；换成别的前缀它就变成 `<前缀>API_KEY`，不再是这个名字 | — |

数字项解析失败（`abc`、空串）就退回默认，不报错。

`.env.example` 是这张表的可复制版本。

## 命令执行器用哪个 shell

命令走哪个 shell **不是**代码决定的，是 `nsh.json` 的 `capabilities.process.execute` 决定的：
名字不在这张清单里，`process.spawn` 在任何子进程启动之前就拒绝。所以 `src/tools/exec.ts`
不写死某一个平台路径，而是维护一条候选链，用第一个能真正启动的：

| 平台 | 顺序 |
|---|---|
| Windows | `DSH_SHELL` → `%ProgramFiles%\Git\bin\bash.exe` → `%LOCALAPPDATA%\Programs\Git\bin\bash.exe` → `bash`（PATH 里那个，通常是 WSL） |
| POSIX | `DSH_SHELL` → `/bin/bash` → `bash` → `sh` |

Windows 上 Git for Windows 的位置由 `%ProgramFiles%`（其次 `%ProgramW6432%`）与 `%LOCALAPPDATA%` 推导，环境里没有这些变量时这两条直接不出现在候选里。

Windows 上这个顺序是量出来的：PATH 里的 `bash` 会解析到 `%SystemRoot%\System32\bash.exe`（WSL），
它回给你 `/mnt/c/...` 这类路径——不是文件工具认的那棵树——而且启动花了 6.5 秒；
Git for Windows 的 bash 回 `/c/...` / `/d/...`，能直接映回盘符，启动 0.6 秒。所以「能从环境
证明存在的 Git bash」排在前面，WSL 只作兜底。路径来自 `%ProgramFiles%` / `%LOCALAPPDATA%`，
不是某台机器的字面量。

但仓库里共享的 `nsh.json` 只授权 `/bin/bash` 和裸名字：`process.execute` 是精确匹配，
Windows 的绝对路径（Git bash、PowerShell 7）放进同一份清单会让 Linux 丢掉整个
`capabilities.process`。所以 Windows 上默认回落到裸 `bash`（通常是 WSL）和裸
`pwsh.exe` / `powershell.exe`（经 PATH）。想用 Git bash 的绝对路径，把
`%ProgramFiles%\Git\bin\bash.exe` 加进**本机**的 `process.execute`；这份修改不要提交，
否则 Linux 又回到同一个问题。

一个都起不来时，错误文本直接点名要改的地方（`nsh.json` 的 `capabilities.process.execute`）
和 `DSH_SHELL`，而不是把一串尝试失败丢给模型。不想动权限清单的话，`pwsh` 工具根本不需要 shell。

`DSH_SHELL` 要能被应用读到，必须列进 `nsh.json` 的 `capabilities.process.env`（本仓库已列）。注意 DeepSeek Harness 自己也会导出 `DSH_SHELL=1` 作为「这是 shell 环境」的标记；执行器忽略纯数字值，不会把 `1` 当成可执行文件去 spawn。

### 被我们停掉的命令不是「退出码 1」

实测 nsh 0.8.1：`process.spawn` 只有 `stdout` / `stderr` / `exit` 三种事件（没有 `close`、
没有 `error`）；主动 `kill()` 结算成 `{ code: 1, signal: null }`；超时结算成
`{ code: 1, signal: null, error: "process timed out", errorCode: "ETIMEDOUT" }`。
Windows 没有信号号，所以「是谁结束的」无法从退出状态反推——执行器只能记住自己调过 `kill()`，
并在结算时把 `code` 归一成 `null`，另用 `timedOut` / `aborted` 两个事实字段说明原因。

`bash` 工具据此渲染：被停掉的命令写 `exit code: signal`（沿用 bash 一直以来的措辞），
后面再跟 `[timed out after Nms]` 或 `[stopped: interrupted before the command exited]`；
只有命令自己结束时才写它真实的退出码。`spawn` 的 `cwd` 必须是绝对路径且在
`capabilities.fs.write` 根内，所以执行器在 spawn 之前先把 `cwd` 绝对化。

`pwsh` 工具不走这条链：它自己解析 PowerShell 的候选（见[工具系统 · pwsh](./tools.md#pwsh)），因此在没有 shell 的机器上也能跑命令。

## 变量前缀

宿主的多个 nsh 应用共用一份 `.env` 时，各选一个不撞名的前缀即可：

```sh
DSH_ENV_PREFIX=PRETCO_      # 之后每一项改读 PRETCO_*
```

规则有四条：

1. 前缀在模块加载时算定，一个进程一个前缀，运行中不变。换前缀请重起进程，否则一半的旋钮指向一个命名空间，另一半指向另一个。
2. `PRETCO_MODEL` 优先，`DSH_MODEL` 仍然认，方便直接搬本仓库的 `.env`。
3. 没有任何前缀的名字不是旋钮。`MODEL` 不会被读。
4. key 是固定三级链，不跟随前缀。

```mermaid
flowchart LR
    A["&lt;前缀&gt;API_KEY"] -->|非空| K["config.apiKey"]
    A -->|空| B["DEEPSEEK_API_KEY"]
    B -->|非空| K
    B -->|空| C["API_KEY"]
    C -->|非空| K
    C -->|空| Z["空串<br/>→ 请求前报错"]
```

`DSH_API_KEY` 不是硬编码的一级，它只是默认前缀下的 `<前缀>API_KEY`。换成 `PRETCO_` 前缀后，第一级变成 `PRETCO_API_KEY`，不会再读别人家的 `DSH_API_KEY`；`DEEPSEEK_API_KEY` 这个通用名则始终兜底。

这条链只是最后一层。provider 用 `apiKeyEnv` 点名一个引用时，引用优先，详见下面「凭据文件与引用」。

纯函数 `resolveConfig(prefix, env)` 可以在不改进程状态的前提下试算：

```ts
resolveConfig("PRETCO_", { PRETCO_MODEL: "x" }).model;  // "x"
```

## .env

nsh 的 `process.env` 每次读取都是新对象，且只读。所以 `.env` 在 `config.ts` 里合并，不写回环境。

```ts
await loadEnvFile(dir);   // 读 <dir>/.env，合并，refreshConfig()
```

- 解析器很小：`KEY = value`，去引号，`#` 开头整行是注释。不支持多行、变量展开。
- 覆盖方向是 `.env` 覆盖进程环境：`.env` 里的非空值盖掉同名的宿主变量；只有空串不覆盖，才回落到宿主值，因为一个空值通常是「忘了填」，而不是「我要置空」。
- 界面层（`ui/App.tsx` 的 `loadKey`）先看 `config.apiKey`，已经有 key 就直接返回，否则依次试 `workdir()` 和它的上一级目录下的 `.env`。
- 测试用 `applyEnv({...})` 注入，等价于读了一份 `.env`。

## provider.json

应用目录（其次工作目录）可以放一份可选的 `provider.json`，一次列出多个 OpenAI 兼容端点：

```json
{
  "active": "deepseek",
  "providers": {
    "deepseek": {
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "authHeader": "authorization",
      "headers": {},
      "models": [{ "id": "deepseek-flash", "name": "DeepSeek Flash" }]
    }
  }
}
```

| 字段 | 作用 |
|---|---|
| `active` | 这个进程用哪个 provider；空或缺失就是「只看环境变量」。`DSH_PROVIDER` 可以临时盖过它 |
| `baseUrl` | endpoint，不带 `/chat/completions` |
| `apiKeyEnv` | 推荐。key 所在的变量名；每请求从凭据文件解析，其次环境变量 |
| `apiKey` | 明文 bearer key，过渡字段；只有没写 `apiKeyEnv` 且环境里也没有 key 时才用 |
| `models[]` | 模型清单，`id` 上线用、`name` 给选择器看；第一个是默认 |
| `headers` | 额外请求头，合并到默认头上 |
| `authHeader` | key 放哪个头，默认 `authorization` |

### 优先级（逐字段，高到低）

```mermaid
flowchart TD
    A["一个字段要解析"] --> B{"环境变量显式设了?<br/>非空且 != 内置默认"}
    B -->|是| E1["用环境变量的值"]
    B -->|否| C{"active provider 给了?"}
    C -->|是| E2["用 provider.json 的值"]
    C -->|否| E3["用内置默认"]
```

「显式」的判定要注意：只有当值非空且不等于内置默认时才算显式。也就是说 `DSH_MODEL=deepseek-flash` 和没写一样，provider 里的模型仍然会赢。否则「文件和默认值恰好一样」就会被误判成用户想固定它。

key 的优先级不同，而且有两条路：

```mermaid
flowchart TD
    A["provider 写了 apiKeyEnv?"] -->|是| B["凭据文件 refs 有值?"]
    B -->|是| S1["用它（ref-stored）"]
    B -->|否| C["环境变量有值?"]
    C -->|是| S2["用它（ref-env）"]
    C -->|否| E["请求前报错<br/>不再去借别的 key"]
    A -->|否| D["config.apiKey 三级链非空?"]
    D -->|是| S3["用它（config）"]
    D -->|否| F["provider 的明文 apiKey?"]
    F -->|是| S4["用它（legacy，告警一次）"]
    F -->|否| G["空 → 请求前报错"]
```

写了 `apiKeyEnv` 就必须解析成功：不会悄悄退到别人的 `DEEPSEEK_API_KEY`，也不会猜 ambient 凭据。这是上游 `llm-pi-ai` 的 fail-loud 规则，照搬过来了。

没有任何值被写回 `config`。`client.ts` 每次组请求时问一次 `resolveProvider()`，环境变量的语义原样保留。

### 读文件的时机

```mermaid
sequenceDiagram
    participant C as client.chat
    participant P as providers.ts
    participant F as secrets-file.ts
    participant D as 磁盘
    C->>P: loadProviders()
    P->>D: stat(provider.json)
    alt mtime 没变
        P-->>C: 用缓存
    else mtime 变了 / 首次
        P->>D: readFile
        P->>P: parseProviders()（坏了就是空文件）
        P-->>C: 新解析结果
    end
    C->>P: await resolveProvider()
    opt provider 写了 apiKeyEnv
        P->>F: loadSecrets()
        F->>D: stat(.credentials.yaml)
        alt mtime/size 没变
            F-->>P: 用缓存
        else 变了 / 首次
            F->>D: readFile + parseSecrets()
            F-->>P: 新解析结果
        end
    end
    P-->>C: { baseUrl, model, apiKey, apiKeySource, headers, authHeader }
```

`resolveProvider` 是 async 的，因为引用要落到磁盘：一次请求一次 stat，换 key 不重启。`requestBody(messages, tools, model)` 因此把 model 作为参数收下，不在自己里面二次解析。

- `loadProviders()` 每次调用都 stat，只有 mtime 变了才重新解析。没有 watcher。
- `resolveProvider(name?)` 是 async 的：`undefined` 表示用 active，`""` 表示「没有 provider」。
- 文件缺失、JSON 坏了、结构不对，一律回落成 `{ providers: {}, active: "" }`，从不抛错。有一条内建测试钉住这点：`a missing file falls back to nothing, and never throws`。

### 只支持 OpenAI 兼容端点

请求是 `POST {baseUrl}/chat/completions`。Anthropic 的 messages API、Google 的 generative-ai API 是另一套线协议，要各自写一个 `Transport`，这里明确不做。

```ts
interface Transport {
  stream(url, headers, body, signal?): Promise<AsyncIterable<string>>;
}
```

`Transport` 是唯一的网络注入点，测试和宿主都靠它。

### 切换模型会新开会话

这一层做在 `ui/App.tsx`，不在循环里：

```mermaid
flowchart TD
    A["每轮请求前"] --> B["loadProviders() → resolveProvider()"]
    B --> C["指纹 = name | baseUrl | model"]
    C --> D{"和上一轮一样?"}
    D -->|是| E["继续用现有会话"]
    D -->|否| F["agent.reset()<br/>清空 entries / current / tokens"]
    F --> G["note: 模型已切换，已新开会话"]
```

旧历史带着上一个模型的 tool_call 形状，接着用容易出格式问题。

## 凭据文件与引用

这一节是这次重构的重点：配置里只留引用，值放在一份私有文件里。

拆自上游 `deepseek-harness/packages/credentials` 与 `packages/llm/llm-pi-ai`，按 NSH 的约束重写：没有 cordis 服务，没有 watcher，没有跨进程锁，也没有引入 YAML 库或新的 npm 依赖。

### 三层职责

```mermaid
flowchart TB
    subgraph seam["seam（纯语义，src/secrets.ts）"]
        S1["引用文法 · normalizeApiKey · resolveSecret"]
    end
    subgraph provider["provider（落盘，src/secrets-file.ts）"]
        S2["解析 · 行级补丁 · 原子写 · 路径"]
    end
    subgraph consumer["consumer"]
        C1["config.ts<br/>默认 key 的三级引用链"]
        C2["providers.ts<br/>apiKeyEnv"]
        C3["ui/App.tsx<br/>每轮 loadSecrets()"]
    end
    S1 --> S2
    C1 --> S1
    C2 --> S1
    C3 --> S1
```

| 上游 | 这里 | 说明 |
|---|---|---|
| `dsh-credentials` | `src/secrets.ts` | 引用文法、`normalizeApiKey`、解析顺序 |
| `dsh-credentials-local` | `src/secrets-file.ts` | 文件格式、行级补丁、原子写、路径 |
| `llm-pi-ai` 的 `apiKeyEnv` | `ProviderConfig.apiKeyEnv` | 配置里只留变量名 |
| `llm-pi-ai` 的 `resolveApiKey` | `resolveProvider()` + `resolveSecret` | 每请求解析，命名了就必须成功 |
| `credentials` 的 records | `records` 段原样保留 | 本仓库没有 OAuth，不解释 |

### 文件在哪

| 顺序 | 路径 |
|---|---|
| 1 | `DSH_CREDENTIALS_FILE`（显式覆盖，测试也用它） |
| 2 | `<宿主数据根>/.credentials.yaml` |
| 3 | `<应用目录>/.credentials.yaml`（没有数据根时，和 `.sessions` 同策略） |

`credentialsPath()` 走这条链，`setCredentialsPath(path)` 给宿主和测试固定它。

### 文件长什么样

```yaml
version: 1

refs:
  DEEPSEEK_API_KEY: sk-...
  OPENAI_API_KEY: sk-...

# 预留给 dsh 的 grant/OAuth 记录：本仓库只原样保留，从不解释。
records: {}
```

规则：

- `version` 必须是 `1`（空文件或只有注释的视为空库，不需要版本）。
- `refs` 的键是 POSIX 标识符，值非空、单行。
- 空值等于未设置；存空串会被拒绝，要删就用 `unsetRef`。
- 值可以加引号（双引号走 JSON 转义，单引号里 `''` 表示一个 `'`），也可以裸写，` #` 之后是注释。
- `records` 段按原文保留，写入 `refs` 时逐字带回。
- 未知顶层键保留并告警一次，不阻断启动。
- 解析失败是响的：报文件路径和行号，不回退到环境变量。

### 代码里怎么用

```ts
import { setRef, unsetRef, describeRef, loadSecrets } from "./src/index";

await setRef("DEEPSEEK_API_KEY", "sk-...");   // 只改那一行，注释/其他 ref/records 都在
await unsetRef("DEEPSEEK_API_KEY");           // 删那一行

const info = await describeRef("DEEPSEEK_API_KEY");
// { configured: true, source: "stored", writable: true, masked: "sk-pr•••••abcd" }
```

界面层在每轮发送前调一次 `loadSecrets()`：mtime 或 size 变了才重读，所以运行中改文件、下一轮就生效，不需要重启。状态栏会显示「密钥来源：凭据文件 / 环境变量 / config / provider.json 明文」。

### 权限这件事，和上游不一样

上游把凭据文件当 0600 资产：不是 0600 就拒绝加载。NSH 的 `fs` 只给了 `readFile` / `writeFile` / `stat` 等，没有 `chmod`，`writeFile` 也没有 mode 参数，文件继承进程 umask（通常 0644）。

所以这里的选择是：

- 读的时候检查 mode，组或其他位有读权限时告警一次（写进 `loadSecrets().warnings`），提示 `chmod 600`，但不拒绝加载。拒绝会让每个 NSH 用户都打不开应用。
- 写入是原子 rename，但权限不变。这条边界如实写在这里。

要真正收紧，用宿主能力或系统手段：

```sh
chmod 600 ~/.local/share/<host>/.credentials.yaml
```

### 迁移

1. 在 `provider.json` 里把 `"apiKey": "sk-..."` 换成 `"apiKeyEnv": "DEEPSEEK_API_KEY"`。
2. 把值放进 `.credentials.yaml` 的 `refs`，或继续用环境变量 / `.env`。
3. 确认 `nsh.json` 的 `fs` 白名单覆盖凭据文件路径（默认在 `${homeDir}` 下，不用改）。

不提供自动迁移：读 `provider.json` 的代码不该同时拥有写凭据文件的权力。

## 重试

`client.ts` 的重试只覆盖请求级失败：

```mermaid
flowchart TD
    A["chat() 第 n 次尝试"] --> B["transport.stream + readStream"]
    B -->|成功| OK["返回 ChatResult"]
    B -->|抛错| C{"signal.aborted?"}
    C -->|是| OUT["直接抛出"]
    C -->|否| D{"已经吐过文本?"}
    D -->|是| OUT
    D -->|否| E{"attempt >= retryLimit?"}
    E -->|是| OUT
    E -->|否| F{"retryable(err)?"}
    F -->|否| OUT
    F -->|是| G["sleep(retryDelayMs * 2^attempt)"]
    G --> A
```

- 可重试：HTTP 429、5xx、流在 `[DONE]` 之前断掉（`code: "EOF"`）、`fetch failed` / `ECONNRESET` / `ETIMEDOUT` 一类网络错误。
- 不重试：`AbortError`、401/403/404、坏 JSON。
- 一旦有文本到达 UI 就不再重试，重试会把已经显示的 token 再显示一遍。

退避是 `retryDelayMs * 2^attempt`，最多 `retryLimit` 次。`signal` 中断会提前结束等待。

## 代码里改配置

宿主可以直接赋值，之后立即生效（下一次请求就会读到）：

```ts
import { config } from "./src/index";      // 宿主里就是它复制过去的那份门面
config.model = "deepseek-v4-pro";
config.apiKey = await mySecretStore.get("llm");
config.maxSteps = 12;
```

唯一不跟着变的是 `PREFIX`，它是 `const`，见上面「变量前缀」。
