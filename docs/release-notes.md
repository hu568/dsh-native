# 发布记录

## 版本语义

nsh 应用没有 npm 的版本解析，版本号只是给人看的。这里的约定：

| 位 | 含义 |
|---|---|
| `0.x.y` | API 未锁定：门面导出、`config` 字段、`provider.json` 形状仍可能改 |
| `1.0.0` | 门面与配置稳定，宿主可以放心复制并长期跟随 |

两处版本号必须一致：`package.json` 的 `version` 与 `nsh.json` 的 `version`；`nsh.json` 的 `build` 每次发行加一。

v0.1.0 之前这两个字段都是 `1.0.0`，那是脚手架生成时的占位值，不是承诺。首次公开发行把它重新起版为 `0.1.0`：门面还没锁定，用 `0.x` 更诚实。

## 发布流程

```mermaid
flowchart LR
    A["nsh check"] --> B["npm run test:unit"]
    B --> C["nsh test tests"]
    C --> D["对齐版本号<br/>package.json + nsh.json"]
    D --> E["git commit"]
    E --> F["git tag -a vX.Y.Z"]
    F --> G["push main + tag"]
    G --> H["gh release create"]
```

对应的命令：

```sh
nsh check && npm run test:unit && nsh test tests
node scripts/check-docs.mjs && node scripts/check-diagrams.mjs docs

# package.json 与 nsh.json 的 version 对齐，nsh.json 的 build 加一
git add -A
git commit -m "chore(release): v0.1.0"

git tag -a v0.1.0 -m "v0.1.0"
git push origin main
git push origin v0.1.0

# 发行说明直接用本文件里「本次发行」那一节
gh release create v0.1.0 --title "v0.1.0" --notes-file /tmp/v0.1.0.md
```

## 文档校验

`docs/` 的图全部是 mermaid。改完之后跑两步，两步都要过。

两个脚本都依赖 `jsdom` 与 `mermaid`。本仓库不带 `node_modules`，所以先把它们装到 `TMP/`（已 `.gitignore`）：

```sh
mkdir -p TMP/mermaid && cd TMP/mermaid
npm init -y && npm install mermaid jsdom
cd ../..

# 1. 解析 + 渲染，逐块报告 diagram type 与 viewBox
node scripts/check-diagrams.mjs docs

# 2. 内链与锚点
node scripts/check-docs.mjs
```

`check-diagrams.mjs` 先在自己旁边找依赖，找不到就去 `./TMP/mermaid/node_modules` 找，所以上面装完就能直接跑；依赖在别处时用 `NODE_PATH` 指过去。

为什么两步都要：mermaid 会把语法错误画成一张 error 图，而不是抛错。只调 `parse()` 不够，还要看 `render()` 出来的 `<svg>` 里没有 `aria-roledescription="error"`；只调 `render()` 也不够，因为错误图本身也是合法的 SVG。

没有装真浏览器时，脚本用 jsdom 顶上：它没有布局引擎，于是脚本给 `getBBox()` 等测量函数提供了按字符数估算的实现。这对「图能不能渲染、节点会不会互相压住」足够用，但不是像素级预览。真要在本地肉眼看，用 VS Code 的 Markdown 预览或 GitHub 都行。

## 本次发行：v0.3.0（Windows 适配）

让同一份代码在 Windows 与 POSIX 上跑同一份测试基线。工具从 9 个变成 10 个（新增 `pwsh`），
shell 不再写死 `/bin/bash`，路径与盘根、命令结局的判定各自收进一个模块。

### 内容

- `src/tools/pwsh.ts` + `src/tools/pwsh-exec.ts`（新）：`pwsh` 工具与它的执行器。每次调用是一个全新的
  `pwsh -NoLogo -NoProfile -NonInteractive -Command`，命令字符串作为单个 argv 元素交给 PowerShell；
  前面拼 UTF-8 输出固定与面向模型的环境（`NO_COLOR` / `PAGER` / `GIT_PAGER`）。候选可执行文件是环境变量的
  纯函数：PowerShell 7 → `%PATH%` 各目录 → Windows PowerShell 5.1 → 裸 `pwsh.exe` / `powershell.exe`，
  取第一个真正启动的并记住；记住的那个消失时退回完整候选表。
- `src/tools/exec.ts`（重写）：shell 候选链（`DSH_SHELL` → 平台推导 → 裸名字）取代写死的 `/bin/bash`；
  按 nsh 0.8.1 实测的进程语义结算（只有 `stdout` / `stderr` / `exit`，没有 `close` 与 `error`）；
  被我们停掉的子进程 `code` 归一成 `null`，另用 `timedOut` / `aborted` 说明原因；`cwd` 先绝对化。
- `src/tools/types.ts`：`ExecResult` 增加可选的 `timedOut` / `aborted`；新增 `PwshResult` / `PwshExec`。
- `src/index.ts`：门面补上 `PwshExec` / `PwshResult` 两个类型导出，宿主要注入自己的 PowerShell 执行器不用深引。
- `src/tools/bash.ts`：状态行按实测事实渲染，被停掉的命令写 `exit code: signal` 加原因标记。
- `src/fs.ts`：`cleanPath` 把 `\` 与 `/` 都当分隔符、盘符当根；`parentOf` 以「父不再变化」为终止条件，
  盘根保持自己的斜杠；内存 fs 的目录播种用同一条规则，不再在 `D:/` 上原地打转。
- `src/paths.ts`：`isDriveRoot` 把 `D:` / `D:\` / `D:/` 一并当成「没有自己的目录」；`appRootOf` 拆成纯函数
  并按目标平台解析盘符路径；家目录读 `USERPROFILE` / `HOME` 环境变量（`os.homedir()` 要宿主授权）；
  `workdir()` 的最后一格是空串而不是 `/`。
- `src/ui/App.tsx`：标题栏的工作目录名按两种分隔符取最后一段；这一格是整行唯一 `flexShrink: 1` 的。
- `nsh.json` / `tests/nsh.json`：`process.execute` 改为 `/bin/bash` 加裸名字共 7 条，`process.env` 放行
  `HOME`、`DSH_SHELL` 等 10 个变量；`tests/nsh.json` 是一份 100644 的真实 JSON，不再是符号链接。
- `tests/resolve-plugin.mjs`：拼路径交给 `node:path`，URL 用 `pathToFileURL`。

### 和上游的有意差异（NSH 约束）

1. nsh 的 `process.spawn` 不接受 `env`，所以面向模型的环境变量在 PowerShell 会话里赋值；效果对命令自己
   启动的子进程一致。
2. nsh 精确匹配 `capabilities.process.execute`，且清单里只要有一条在当前系统上不是合法绝对路径就丢掉整个
   `capabilities.process`。因此共享清单只写 POSIX 绝对路径与裸名字，Windows 的绝对路径留在本机清单里。
3. 没有 PTY，也没有持久 shell：每次调用都是一棵新进程树。

### 质量

| 检查 | 结果 |
|---|---|
| `nsh check` | 通过 |
| `npm run test:unit` | 71 / 71 |
| `nsh test tests` | 328 / 328（Windows 与 POSIX 同一份） |
| `scripts/check-docs.mjs` | 48 条内链，0 断链 |
| `scripts/check-diagrams.mjs` | 48 张 mermaid 图，0 失败 |

### 已知边界

- 共享清单在 Windows 上默认回落到裸 `bash`（通常是 WSL）与裸 `pwsh.exe` / `powershell.exe`；要用 Git for
  Windows 的绝对路径，只能改本机清单，那份修改不要提交。
- `pwsh` 执行器不做存在性探测，只认「真正启动」：Microsoft Store 的 App Execution Alias 探测得到、
  `CreateProcess` 起不来，因此排在后面。
- 5.1 下的非 ASCII stdin 可能被错误解码：preamble 只固定输出编码。
- 以 `param(...)`、`#requires`、`using` 开头的命令在 preamble 下跑不了，`param(...)` 要包进 `& { … }`。
- 发行时仍要对齐 `package.json` 与 `nsh.json` 的 `version`，并给 `nsh.json` 的 `build` 加一。

## v0.2.0

会话管理重构：从「一个 JSON 整文件重写」改为「只增不改的事件日志 + 不可变段文件」。
拆自 deepseek-harness 的 `dsh-session` / `dsh-session-persistence-jsonl` /
`dsh-session-projection` / `dsh-session-format`，按 NSH 约束适配，没有新增依赖。
磁盘格式从 v0 升到 v1，旧会话在第一次载入时自动迁移。

### 内容

- `src/session-log.ts`（新，638 行）：六类事件（`user/message`、`assistant/message`、
  `tool/result`、`usage`、`title/set`、`session/recovered`）、封闭校验、
  `foldSession` / `deriveMessages` / `deriveUsage` / `titleFor` / `deriveStats`、
  崩溃修复计划 `planRepair`。纯逻辑，不碰文件。
- `src/session-store.ts`（新，765 行）：`<id>/header.json` + `log/<firstSeq>.jsonl`
  段文件；seq 连续校验、段不可变、坏尾改名 `.torn` 后按完整前缀重建；
  旧 `<id>.json`（v0）首次 `load` 自动迁移；打开时给未闭合的 tool_call 补
  `TOOL_OUTCOME_UNKNOWN` 结果并落盘；同一 store 内按 id 串行化；内存 store 语义一致。
- `src/session.ts`（改写）：门面旧 API 不变（`createFileStore` / `createMemoryStore` /
  `save` / `load` / `list` / `latest`），新增 `openSession` / `append`；
  `SessionRecord.usage` 为新增可选字段。
- `src/agent.ts`：`trimHistory` 只裁「发给模型的请求副本」，`Agent.messages` 保留全量，
  历史不再被保存动作删掉；`resume(messages, usage?)` 恢复累计用量。
- `src/ui/App.tsx`：保存 usage，载入时恢复 token 计数。
- `src/index.ts`：导出事件层（`SESSION_FORMAT_VERSION`、事件类型与构造器、
  `foldSession`、`deriveStats`、`parseEvent` / `encodeEvent`、`planRepair` 等）。
- 文档：`sessions-and-paths.md` 整篇重写（8 张 mermaid）；architecture / embedding /
  index / development / agent-loop / README 同步。

### 和上游的有意差异（NSH 约束）

1. nsh 的 `fs/promises` 没有 `appendFile` / `open` / `fsync`，`writeFile` 的
   `{ flag: "a" }` 会截断而不是追加。所以 DSH 的「单文件追加 + fsync」改为
   「每次保存写一个新段文件」，提交点是 `tmp + rename`，不承诺 fsync 级掉电持久性。
2. 不写 `turn/start`、`step`、`tool/call`、`surface/replace` 事件：turn 由用户消息
   边界投影；裁剪只作用于请求副本，日志保留全量；没有压缩/替换事件。
3. 不做 fork、sqlite 查询、zstd、格式 v2+，也没有跨进程文件锁。

### 升级与回退

- 无需手动迁移：旧 `<id>.json` 在第一次 `load` / `open` 时转成 `<id>/` 目录，
  成功后删除旧文件；失败时旧文件仍在，下次重试。
- v1 会话是目录：拷贝会话要整目录拷，只拷 `header.json` 不够。
- 回退到 0.1.x 之前请保留整个会话目录或旧 `.json` 副本：旧版本只认 `<id>.json`，
  会把 v1 目录当成不存在。

### 质量

| 检查 | 结果 |
|---|---|
| `nsh check` | 通过，零诊断 |
| `npm run test:unit` | 71 / 71（新增 28 条事件/投影/修复用例） |
| `nsh test tests` | 256 / 256（新增 42 条存储/迁移/坏尾/对抗用例） |
| `scripts/check-docs.mjs` | 45 条内链，0 断链 |
| `scripts/check-diagrams.mjs` | 47 张 mermaid 图，0 失败 |

### 已知边界

- 段文件数随保存次数增长；读取时按文件名合并，当前不做段合并（compaction）。
- 同一进程内按 id 串行化；跨进程并发写同一会话没有锁。
- 只支持 v0 → v1 一条迁移边；v1 之后的格式变化会再加一条相邻迁移。
- 坏尾路径会按已完整前缀重建同名段文件；已提交事件本身不会被改写。

## v0.1.3

一次只改文字的发行。`src/`、门面导出、`config` 字段、`provider.json` 形状、`nsh.json` 的权限面全未动，复制内核的宿主不受影响。

### 内容

- 11 篇文档统一语气：去掉那些只为抬句子的加粗，被强调的语义交给句子本身；手动折行的长句合回单行。
- 术语对齐：状态栏、凭据文件、写死、可配这类说法在全文各只有一种写法。
- `architecture.md` 的「进程级可变状态」从 mermaid 图换成表：它本来是一份状态清单，表格比图直接，图留给真正有流向的地方。图总数因此从 45 张变成 44 张。
- 斜杠并列与破折号插入语改写成正常句子（`ui.md`、`skills.md`、`development.md` 里的几处）。

### 质量

| 检查 | 结果 |
|---|---|
| `nsh check` | 通过 |
| `npm run test:unit` | 43 / 43 |
| `nsh test tests` | 214 / 214 |
| `scripts/check-docs.mjs` | 42 条内链，0 断链 |
| `scripts/check-diagrams.mjs` | 44 张 mermaid 图，0 失败 |

已知边界同 v0.1.2，没有变化。

## v0.1.2

把模型 key 从配置里赶出去：`provider.json` 只写引用（`apiKeyEnv`），值放进宿主数据根下的私有凭据文件，按请求解析。拆自上游 `deepseek-harness/packages/credentials` 与 `packages/llm/llm-pi-ai`，按 NSH 的约束重写，没有新增依赖。

### 内容

- `src/secrets.ts`（新）：引用文法 `credentialRef` / `isCredentialRefName`、`normalizeApiKey`（trim、拒空、拒 HTTP 头带不动的字符）、`resolveSecret` 的 stored 到 env 到 legacy 顺序、`maskCredential`、`describeRef` 的安全形状。
- `src/secrets-file.ts`（新）：`<数据根>/.credentials.yaml` 的零依赖 YAML 子集解析、行级补丁（只改目标行，注释与 `records` 段原样保留）、原子写、mtime/size 缓存、`setRef` / `unsetRef` / `loadSecrets` / `describeRef` 与 `DSH_CREDENTIALS_FILE` 覆盖。
- `provider.json`：新增 `apiKeyEnv`；发送时按「凭据文件、环境、config、明文 apiKey」解析，命名了引用就必须解析成功，绝不借用别的 key；明文 `apiKey` 的告警只出一次。
- `resolveProvider()` 改为 async，`requestBody(messages, tools, model)` 不再自己解析；`client.chat` 每请求各 stat 一次两个文件，因此换 key 不用重启。
- 界面：每轮发送前读一次凭据文件，状态栏显示「密钥来源」；文件解析失败直接报错，不回退到环境变量。
- `DSH_PROVIDER`：临时选用 `provider.json` 的某个条目，不用动文件；`active` 仍是默认。
- Command Code：`provider.json` 增加 `commandcode` 端点（`https://api.commandcode.ai/provider/v1`，OpenAI 兼容），`nsh.json` 放行 `api.commandcode.ai`。键放在 `.credentials.yaml` 的 `COMMANDCODE_API_KEY`，和别的 provider 走同一套引用解析。
- 门面：导出 `setRef` / `unsetRef` / `loadSecrets` / `describeRef` / `resolveSecret` / `credentialsPath` / `setCredentialsPath` / `mergedEnvironment` 等，宿主可直接接管。
- 文档：`docs/configuration.md` 新增「凭据文件与引用」一节；architecture、embedding、README、`.env.example` 一并对齐。

### 和上游的两处有意差异

1. 没有 chmod 0600，也不拒绝加载。NSH 的 `fs` 没有 `chmod`，`writeFile` 没有 mode 参数，文件继承 umask。读时检查 mode 并告警一次，但不把应用锁死。这条边界写在文档里。
2. `records` 只保留、不解释。本仓库没有 OAuth / grant，保留格式是为了和 dsh 共用同一份文件时不丢数据。

### 质量

| 检查 | 结果 |
|---|---|
| `nsh check` | 通过 |
| `npm run test:unit` | 43 / 43（新增 16 条凭据语义用例） |
| `nsh test tests` | 214 / 214（新增 29 条文件用例 + 9 条 provider / 配置用例） |
| `scripts/check-docs.mjs` | 42 条内链，0 断链 |
| `scripts/check-diagrams.mjs` | 45 张 mermaid 图，0 失败 |

### 已知边界

- 同一 OS 用户的 `bash` 仍能读凭据文件；文件权限挡不住 agent 自己。
- `.env` 仍是明文后备；旧 `provider.json` 的明文 `apiKey` 仍可用，只是告警。
- YAML 子集不支持多行值、锚点、变量展开；遇到就明确报错，不猜。
- 没有跨进程写锁与 watcher；单进程加每请求 stat 是本仓库的既定形状。

## v0.1.1

v0.1.0 之后的第一轮修补：把默认模型换成 `deepseek-flash`，把测试范围收拢到本仓库，README 收敛成一页。没有改门面，没有改 `nsh.json` 的权限面。

### 内容

- 默认模型改为 `deepseek-flash`（原 `deepseek-chat`）：`src/config.ts` 的默认值、`.env.example`、`provider.json` 里的模型清单（`deepseek-flash` / `deepseek-v4-pro`）、`docs/configuration.md` 一并对齐。
- 测试只看 `tests/`：`package.json` 的 `test` 脚本与文档里的发布流程改成 `nsh test tests`，不再把 `TMP/` 里别的应用自带的用例卷进来。新增 `tests/App.tsx` 复用根入口、`tests/nsh.json` 链接根权限清单，配置仍然只有一份。
- README 重写为一页入口：删掉与 `docs/` 重复的长表，只留跑起来、结构、9 个工具、配置、测试、权限、文档索引。它不再是第二份文档。

### 质量

| 检查 | 结果 |
|---|---|
| `nsh check` | 通过 |
| `npm run test:unit` | 27 / 27 |
| `nsh test tests` | 175 / 175 |
| `scripts/check-docs.mjs` | 41 条内链，0 断链 |
| `scripts/check-diagrams.mjs` | 43 张 mermaid 图，0 失败 |

已知边界与上游关系同 v0.1.0，没有变化。

## v0.1.0

第一个公开版本。仓库此前是 `main` 上的开发历史，v0.1.0 是把它整理成可读、可复制、可发布的形态。

### 内容

- 内核：`Agent` / `runLoop` / `Transport` / `SessionStore` / `FsLike` 五件套，内核（`src/` 去掉 `ui/`）约 3300 行、含注释；除 `ui/App.tsx` 外不 import `nsh`。
- 工具：9 个，构建期写死，即 `bash` `read` `write` `edit` `ls` `grep` `glob` `skill` `web_search`。
- `provider.json`：多 OpenAI 兼容端点，逐字段优先级，切换模型强制新开会话。
- 技能：`SKILL.md` 的三级发现（workdir / repo / home），无 YAML 解析器。
- 界面：一个屏幕，流式渲染、工具结果折叠、会话选择器、五个快捷键。
- 文档：`docs/` 的开发文档，README 收敛为面向使用者的入口。

### 质量

| 检查 | 结果 |
|---|---|
| `nsh check` | 通过 |
| `npm run test:unit` | 27 / 27 |
| `nsh test tests` | 175 / 175 |

测试默认只扫描 `tests/`，不会混入 `TMP/` 等目录里的用例。CI 也只跑本仓库的用例。

### 已知边界

这些不是待办，是边界：

- 没有插件系统、没有动态加载。工具集是 `src/tools/index.ts` 的一张数组。
- 没有 JSON-RPC / SDK 服务端。界面在应用内。
- 没有 MCP、没有 `tool_search`。两者都需要运行时发现工具，与写死的注册表冲突。
- 没有 `powershell`。只跑 Linux，`nsh.json` 只授权 `/bin/bash`。
- 没有 `codemode`。打包运行时禁掉了 `new Function` / `eval`。
- 没有图片输入、没有 compaction 摘要。`trimHistory` 只丢最老的消息；要摘要就在那一处加一次请求。
- 会话写入不是崩溃安全的原子事务。整文件写加 rename，没有锁。
- 同一轮的工具不限流。需要时在 `runLoop` 外面套信号量。
- 只有 Linux 真机跑过。macOS / Windows / iOS / Android 的路径、快捷键、字体未验证。

### 与上游的关系

dsh-native 是 deepseek-harness `packages/bundle/sdk-minimal` 的重写，对照阅读、不含其源码分发。循环语义、工具声明、消息形状保持一致。

## 历史

| 版本 | 日期 | 说明 |
|---|---|---|
| v0.3.0 | 2026-12-08 | Windows 适配：新增 `pwsh` 工具，shell 改为候选链，路径与盘根、命令结局判定跨平台统一；门面补 `PwshExec` / `PwshResult` |
| v0.2.0 | 2026-12-07 | 会话管理重构：事件溯源日志 + 段文件持久化，v0 会话自动迁移，崩溃修复与用量恢复；门面旧 API 不变 |
| v0.1.3 | 2026-12-07 | 文档发行：去加粗、合并折行、术语对齐，`architecture.md` 的状态图改表（无代码改动） |
| v0.1.2 | 2026-12-06 | 模型 key 移出配置：`apiKeyEnv` 引用加私有 `.credentials.yaml`；Command Code 端点；`resolveProvider()` 改为 async |
| v0.1.1 | 2026-12-05 | 默认模型改为 `deepseek-flash`；测试只看 `tests/`；README 收敛为一页 |
| v0.1.0 | 2026-12-05 | 首个公开发行：内核、9 工具、多 provider、技能、`docs/` |

更早的提交在 git 历史里，没有对应的标签。
