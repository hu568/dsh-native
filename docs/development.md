# 开发指南

## 环境

| 需要 | 说明 |
|---|---|
| nsh | `curl -fsSL https://nsh.dev/install.sh | sh`，装到 `~/.local/bin`。执行器与 pwsh 执行器依赖的进程语义（只有 `stdout` / `stderr` / `exit`，没有 `close` 与 `error`）是在 0.8.1 上实测的 |
| Node ≥ 22 | 只为了跑内核的纯逻辑单测（`node:test`），不参与应用运行 |
| GTK 4 + WebKitGTK 6.0 | 只有 `.tsx` 用例需要，即使不画窗口；Windows 上不需要。Debian/Ubuntu：`libgtk-4-1 libwebkitgtk-6.0-4` |

`.nsh/` 是 nsh 生成的类型与工具目录，不入库（见 `.gitignore`）。

```sh
cp .env.example .env      # 至少填 DEEPSEEK_API_KEY
nsh run --target tui      # 终端
nsh run                   # 桌面窗口
```

## 四套检查

```mermaid
flowchart LR
    A["nsh check<br/>类型"] --> B["npm run test:unit<br/>内核单测"]
    B --> C["nsh test tests<br/>项目用例"]
    C --> D["e2e<br/>真模型，手动"]
    D --> E["可以提交"]
```

```sh
nsh check                                     # 1. 类型检查
npm run test:unit                             # 2. 内核单测（Node 直跑，不需要引擎）
nsh test tests                                # 3. 项目用例（含界面，网络打桩）
nsh test --target tui tests/e2e.test.tsx      # 4. 真模型端到端（要真 key，手动跑）
```

当前基线：

| 命令 | 结果 |
|---|---|
| `nsh check` | 通过 |
| `npm run test:unit` | 71 / 71 |
| `nsh test tests` | 见下方「测试基线」 |

默认只扫描本项目的 `tests/`，不会混入 `TMP/` 等目录里的用例。`tests/App.tsx` 复用根入口。

### `tests/nsh.json` 为什么是一份真实文件

`tests/` 下这份 `nsh.json` **必须**是和根 `nsh.json` 同步的真实 JSON 文件。

一开始它是指向 `../nsh.json` 的符号链接，POSIX 上没问题，但 Windows 默认关掉符号链接支持（`core.symlinks=false`），检出来的只是 11 字节的文本文件 `../nsh.json`，`nsh test` 直接报：

```text
error nsh.json is not JSON: expected value at line 1 column 1
```

而这个文件不能简单删掉。它的作用是给 **测试里 `open()` 打开的那个应用**授权：`nsh test` 的外壳进程会向上找到仓库根的 `nsh.json`，但被 `open()` 打开的应用只认离测试文件最近的那份 manifest。删掉 `tests/nsh.json` 后，外壳照跑，应用侧却没有任何能力：

```text
filesystem read of `D:\CODE\dsh-native\package.json` is not granted by capabilities.fs.read
```

所以它是一份**手写镜像**：`capabilities` 与根 `nsh.json` 逐字段一致。**改权限必须两处一起改**，这是这份文件唯一的维护成本。现在是 34 条 `network.hosts`、`fs.read` / `fs.write` 各 3 个根、7 条 `process.execute`、10 条 `process.env`。

只把 JSON 内容写进去还不够：这个文件必须以 **100644 的普通文件**提交。Windows 上符号链接被检成文本文件时，编辑内容再提交，git 里仍然是 `120000`（符号链接）；Linux 检出后它就是一个指向那段 JSON 文本的符号链接，`nsh test` 会报 `File name too long` / `nsh.json is not JSON`。提交前用 `git ls-files -s tests/nsh.json` 确认第一列是 `100644`，不是 `120000`。

两边是否还对得上，一条命令就能查：

```sh
node -e "const a=require('./nsh.json'),b=require('./tests/nsh.json');if(JSON.stringify(a.capabilities)!==JSON.stringify(b.capabilities)){console.error('tests/nsh.json 的 capabilities 与根 nsh.json 不一致');process.exit(1)}console.log('capabilities 一致')"
```

三个容易踩的点：

- `fs` 的根必须是绝对路径，没有「当前目录」占位符。`${pluginDir}` 在 `nsh test` 下解析到用户 home（**不是**仓库目录），`${appDir}` 不是合法占位符（会被忽略并警告），相对的 `.` / `..` 不授予任何权限。因此这里写的是本机绝对路径 `D:\CODE\dsh-native`，**换机器要改**。
- `process.execute` 是**精确匹配**：`/bin/bash` 与 `bash` 是两项不同的授权，裸名字由 nsh 通过宿主 `PATH` 解析。清单里不要混入某一平台的绝对路径——Linux 上只要有一条不是绝对路径（例如 `C:\Program Files\...`），nsh 会把整个 `capabilities.process` 丢掉并警告，bash 与 abort 用例全挂。所以这里只写 `/bin/bash` 与裸名字；Windows 的 Git bash / PowerShell 绝对路径不在共享清单里，执行器在绝对候选被拒后回落到裸名字（`pwsh.exe` / `powershell.exe` / `bash`）。要钉死本机 Git bash 的绝对路径，只能改本机清单，那就不再跨平台。
- `network.hosts` 必须镜像过去。缺了它，`fetch` 在能力检查阶段就被拒绝，网络打桩的用例会假失败。

### 测试基线

三个数分开看，不要混：

| 命令 | 结果 |
|---|---|
| `nsh check` | 通过 |
| `npm run test:unit` | 71 / 71 |
| `nsh test tests` | 328 / 328 |

Windows 与 POSIX 现在都跑这一份基线。两边的差异都收在下面几处，不再有「某个平台少跑几条」的说法：

| 差异 | 收在哪里 |
|---|---|
| 路径分隔符与盘根 | `src/fs.ts` 的 `cleanPath` 把 `\` 折成 `/`，`parentOf` 以「父不再变化」为终止条件（`/` 与 `D:/` 都收敛） |
| 哪个 shell 能跑 | `src/tools/exec.ts` 从环境推导候选，取第一个真正启动的；`DSH_SHELL` 可覆盖 |
| 哪个 PowerShell 能跑 | `src/tools/pwsh-exec.ts` 的 `candidatePwshPaths` 是环境变量的纯函数，绝对候选之后回落到裸名字 |
| 命令怎么算结束 | Windows 把强杀报成退出码 1、无信号，所以「被停掉」靠实测的 `timedOut` / `aborted` 判定，不看退出码 |
| 应用目录 | `src/paths.ts` 把 `/` 与盘根都当成「没有自己的目录」，交回下一级回落 |
| Node loader 拼路径 | `tests/resolve-plugin.mjs` 用 `node:path` 拼候选、用 `pathToFileURL` 转 URL（手写 `file://` + `D:\...` 是非法 URL） |

跑之前先确认 `npm run test:unit` 与 `nsh check` 是通过的，那两条不依赖引擎、结论最稳。

## 测试怎么组织的

```
tests/
  App.tsx                nsh test tests 的应用入口，复用根 App.tsx
  nsh.json               根权限清单的镜像（真实 JSON，见上）
  unit/*.test.mjs        纯 Node，node:test，跑内核
  *.test.ts              nsh test，逻辑 + 工具 + 界面 + 网络打桩
  *.test.tsx             nsh test 的界面用例
  e2e.test.tsx           真模型 + 真 bash，手动跑
  fixture.tsx            界面用例的挂载入口（config.apiKey 预设）
  session_fixture.tsx    同上，另设独立 sessionDir
  resolve-hook.mjs       Node 的 loader 注册
  resolve-plugin.mjs     loader：补扩展名（.ts / .tsx / index.ts / index.tsx）、剥类型
```

### 内核为什么能在 Node 里跑

```mermaid
flowchart LR
    SRC["src/*.ts<br/>源码一行不改"] --> H["resolve-hook.mjs<br/>register()"]
    H --> P["resolve-plugin.mjs"]
    P --> P1["无扩展名的相对 import<br/>依次试 .ts / .tsx / index.ts / index.tsx"]
    P --> P2["stripTypeScriptTypes() 剥类型"]
    P1 --> N["node:test 直接跑"]
    P2 --> N
```

代价是 Node 26 上会打两条运行时告警（`stripTypeScriptTypes` 的 ExperimentalWarning 与 `module.register()` 的 DeprecationWarning），不影响结果。

拼路径一律交给 `node:path`，URL 一律用 `pathToFileURL`：`join(base, "index.ts")` 在 Windows 上得到 `D:\x\index.ts`，手写 `"file://" + 路径` 会拼出 `file://D:%5Cx%5Cy`，Node 直接判非法 URL。`resolve-hook.mjs` 注册插件也用 `new URL("./resolve-plugin.mjs", import.meta.url)`，不自己拼 `../`。

### 工具为什么能用内存 fs 测

`nsh test` 是无头引擎，默认没有文件系统（连 `/tmp` 都没有，除非 `nsh.json` 授权）。所以工具不 import `fs/promises`，而是走 `ctx.fs`（`FsLike`，8 个方法）。

```mermaid
flowchart TD
    T["工具 run(args, ctx)"] --> F{"ctx.fs ?"}
    F -->|有| M["createMemoryFs 的 Map<br/>测试里凭空造树"]
    F -->|没有| R["realFs = fs/promises"]
    M --> O["同一个字符串结果"]
    R --> O
```

`tests/fs.test.ts` 的 `has the same eight methods` 钉住接口宽度：加第 9 个方法要同步改内存实现，这是有意的摩擦。

内存树的键要用**平台无关的绝对路径**造，别写字面 `"/work"`。原因：工具层用 `node:path` 解析相对路径，Windows 上 `/work` 会变成 `D:\work`，和种子里那个 `/work` 不是同一个键，用例就会莫名其妙地「找不到文件」。写法是拿 `resolve(...)` 造一个基路径，再用 `"/"` 拼子路径（内存 fs 按 `/` 归一）：

```ts
const WORK = resolve("/work");
const fs = createMemoryFs({ [WORK + "/lines.txt"]: "one\ntwo\n" });
await read.run({ path: WORK + "/lines.txt" }, { cwd: WORK, fs });
```

### 网络怎么打桩

`Transport` 是唯一的网络注入点。界面用例通过 `open(..., { network: {...} })` 拦截：

```ts
const app = await open("./session_fixture.tsx", {
  platform: "linux",
  network: {
    "POST https://api.deepseek.com/chat/completions": () => ({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: chunk({ choices: [{ delta: { content: "完成" } }] }) + "data: [DONE]\n\n",
    }),
  },
});
```

逻辑用例干脆注入一个 `Transport` 对象，见 `tests/host.test.ts`。

## 代码约定

### 源文件

- 加新文件时，在[架构总览](./architecture.md#目录结构)的结构表里补一行。
- 文件头一段注释说清「这个模块负责什么、不负责什么」。
- 注释写为什么，不写是什么。现有的注释密度是标尺，不是参考。
- 除了工具文件为了导入方便保留的 `export default`，其余用具名导出。

### 类型

- `.nsh/tsconfig.json` 里 `isolatedModules: true`、`strict: true`。这份配置由 nsh 生成，别直接改；要加选项就写在根 `tsconfig.json` 里。
- 类型导入统一写 `import type`。这是约定，不是编译器的强制。好处是剥类型时（`tests/resolve-plugin.mjs`）不会留下悬空的运行时导入。
- 不用 `any`。未知形状的 JSON 用 `unknown` 加类型守卫（参考 `providers.ts` 的 `isObject`）。
- 不可变的常量用 `as const`（参考 `theme.ts`）。

### 错误

两条铁律：

```mermaid
flowchart TD
    A["工具遇到错误"] --> B["throw new Error('人话')"]
    B --> C["runLoop 的 try/catch"]
    C --> D["'Error: ' + message<br/>作为 toolResult 回填"]
    D --> E["循环继续"]
    F["读取外部状态<br/>provider.json / SKILL.md / .env / dataDir"] --> G["try/catch 后回落成「没有」"]
    G --> H["从不抛错"]
```

1. 工具抛错，循环兜住。工具只 `throw`，不要自己 catch 了返回 `"Error: …"`。
2. 读取外部状态从不抛错。参考 `providers.ts` / `skills.ts` / `config.ts`。

### 路径与文件

- 工具里一律 `resolvePath(ctx, path)`，不要 `process.cwd()`、不要自己 `join`。
- 会话与工作目录一律走 `paths.ts`，别在别处拼 `process.dataDir`。
- 不直接 `import fs` 做业务读写，走 `ctx.fs` / `fsOf(ctx)`。只有存储层五个模块直接 `import fs/promises`：`fs.ts`（它就是那个实现）、`config.ts`（`.env`）、`providers.ts`（`provider.json`）、`secrets-file.ts`（凭据文件）、`session-store.ts`（会话 header 与段文件）。其中 `session-store.ts` 是会话文件的唯一直接读写处：`session.ts` 只做目录推导和门面，不碰文件。它们跑在存储层，不在工具层。

### 文件名

测试文件的主题名跟源码文件名一致（`tools.ts` 对 `tests/tools.test.ts`）。保持这个映射比统一大小写重要。

## 加东西的检查清单

加一个工具：见[工具系统 · 加一个工具](./tools.md#加一个工具)。

加一个配置项：

1. `src/config.ts` 的 `Config` 接口加字段。
2. `DEFAULTS` 加默认值。
3. `resolveConfig` 里加一行（字符串用 `str`，数字用 `num`）。
4. `.env.example` 补注释掉的示例。
5. [配置文档](./configuration.md#环境变量全表)的表里补一行。
6. `tests/config.test.ts` 补一条，尤其是它不是字符串的时候。

加一个事件类型：

1. `src/model.ts` 的 `AgentEvent` 联合里加。
2. `agent.ts` 的 `runLoop` 里发它。
3. `ui/App.tsx` 的 switch 加 case（`default` 会静默吞掉，别忘了）。
4. `tests/unit/loop.test.mjs` 或 `tests/agent.test.ts` 断言顺序。

## 已知的坑

| 坑 | 表现 | 避免方式 |
|---|---|---|
| 在父层读 accessor | 回复只更新一次 | 把 `item` 函数传下去，子层再调用 |
| `String.replace` 处理 `$&` | 替换文本被吃掉 | 手工 splice（`edit.ts` 已这么做） |
| 历史以 tool 结果开头 | 端点 400 | `trimHistory` / `resume` 都跳过开头连续的 tool |
| 重试已输出的流 | 屏幕上重复 token | `client.ts` 的 `emitted` 标志 |
| 在渲染期 `Date.now()` | 行不更新 | 用 signal 存时间，或接受它是静态的 |
| `process.env` 写入 | 静默无效 | `.env` 在 `config.ts` 内部合并 |
| 清单里混入某一平台的绝对路径 | Linux 上整个 `capabilities.process` 被丢掉，bash / abort 用例全挂 | `process.execute` 只写 `/bin/bash` 与裸名字，见上文 |
| `tests/nsh.json` 提交成符号链接 | POSIX 检出后指向那段 JSON 文本，`nsh test` 报 `File name too large` | 提交前 `git ls-files -s tests/nsh.json` 确认是 `100644` |

## 文档里的图

`docs/` 的流程图与时序图一律用 mermaid，不用文本块画图。

改完图必须验证两件事，缺一不可：

1. 能解析。mermaid 12 的 `mermaid.parse()` 不抛错。
2. 能渲染。`mermaid.render()` 产出 `<svg>`，且不是它自己的错误图。mermaid 会把语法错误画成一张 error 图，而不是抛错，只看 parse 会漏掉。

测试与实现见[发布记录 · 文档校验](./release-notes.md#文档校验)。

## CI

`.github/workflows/test.yml`，`ubuntu-24.04`：

```mermaid
flowchart LR
    A["checkout@v5"] --> B["setup-node@v4<br/>Node 24"]
    B --> C["apt: libgtk-4-1<br/>libwebkitgtk-6.0-4"]
    C --> D["install nsh"]
    D --> E["nsh check"]
    E --> F["npm run test:unit"]
    F --> G["nsh test tests"]
```

Node 20 在 runner 上已弃用，别降回去。本地能过 CI 的最小验证就是上面「四套检查」的前三条。

CI 只跑 Linux。Windows 上的同一份基线是本地跑出来的，跨平台的差异都收在「测试基线」那张表里。

## 提交与发布

见[发布记录](./release-notes.md)。
