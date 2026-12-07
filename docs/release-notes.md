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

## 本次发行：v0.1.3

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
| v0.1.3 | 2026-12-07 | 文档发行：去加粗、合并折行、术语对齐，`architecture.md` 的状态图改表（无代码改动） |
| v0.1.2 | 2026-12-06 | 模型 key 移出配置：`apiKeyEnv` 引用加私有 `.credentials.yaml`；Command Code 端点；`resolveProvider()` 改为 async |
| v0.1.1 | 2026-12-05 | 默认模型改为 `deepseek-flash`；测试只看 `tests/`；README 收敛为一页 |
| v0.1.0 | 2026-12-05 | 首个公开发行：内核、9 工具、多 provider、技能、`docs/` |

更早的提交在 git 历史里，没有对应的标签。
