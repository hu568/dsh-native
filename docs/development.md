# 开发指南

## 环境

| 需要 | 说明 |
|---|---|
| **nsh** ≥ 0.7 | `curl -fsSL https://nsh.dev/install.sh | sh`，装到 `~/.local/bin` |
| **Node** ≥ 22 | 只为了跑内核的纯逻辑单测（`node:test`），不参与应用运行 |
| **GTK 4 + WebKitGTK 6.0** | 只有 `.tsx` 用例需要，即使不画窗口。Debian/Ubuntu：`libgtk-4-1 libwebkitgtk-6.0-4` |

`.nsh/` 是 nsh 生成的类型与工具目录，**不入库**（见 `.gitignore`）。

```sh
cp .env.example .env      # 至少填 DEEPSEEK_API_KEY
nsh run --target tui      # 终端
nsh run                   # 桌面窗口
```

## 四套检查

```mermaid
flowchart LR
    A["nsh check<br/>类型"] --> B["npm run test:unit<br/>内核 27 例"]
    B --> C["nsh test tests<br/>项目 175 例"]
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
| `npm run test:unit` | 27 / 27 |
| `nsh test tests` | 175 / 175 |

默认只扫描本项目的 `tests/`，不会混入 `TMP/` 等目录里的用例。`tests/App.tsx`
复用根入口，`tests/nsh.json` 链接根权限清单，配置仍只有一份。

## 测试怎么组织的

```
tests/
  App.tsx                nsh test tests 的应用入口，复用根 App.tsx
  nsh.json               根权限清单的符号链接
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

代价是 Node 26 上会打两条运行时告警（`stripTypeScriptTypes` 的 ExperimentalWarning
与 `module.register()` 的 DeprecationWarning），不影响结果。

### 工具为什么能用内存 fs 测

`nsh test` 是无头引擎，默认没有文件系统（连 `/tmp` 都没有，除非 `nsh.json` 授权）。
所以工具不 import `fs/promises`，而是走 `ctx.fs`（`FsLike`，8 个方法）。

```mermaid
flowchart TD
    T["工具 run(args, ctx)"] --> F{"ctx.fs ?"}
    F -->|有| M["createMemoryFs 的 Map<br/>测试里凭空造树"]
    F -->|没有| R["realFs = fs/promises"]
    M --> O["同一个字符串结果"]
    R --> O
```

`tests/fs.test.ts` 的 `has the same eight methods` 钉住接口宽度：
加第 9 个方法要同步改内存实现，这是有意的摩擦。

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

- **不加新的目录层级。** 需要新文件就在 `src/` 下平铺一个，并在
  [架构总览](./architecture.md#目录结构) 的结构表里补一行。
- 文件头一段注释说清「这个模块负责什么、不负责什么」。
- 注释写**为什么**，不写**是什么**。现有的注释密度是标尺，不是参考。
- 除了工具文件为了导入方便保留的 `export default`，其余用具名导出。

### 类型

- `.nsh/tsconfig.json` 里 `isolatedModules: true`、`strict: true`（这份配置由 nsh 生成，
  别直接改；要加选项就写在根 `tsconfig.json` 里）。
- 类型导入统一写 `import type`：这是**约定**，不是编译器的强制。
  好处是剥类型时（`tests/resolve-plugin.mjs`）不会留下悬空的运行时导入。
- 不用 `any`。未知形状的 JSON 用 `unknown` + 类型守卫（参考 `providers.ts` 的 `isObject`）。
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

1. **工具抛错，循环兜住。** 工具只 `throw`，不要自己 catch 了返回 `"Error: …"`。
2. **读取外部状态从不抛错。** 参考 `providers.ts` / `skills.ts` / `config.ts`。

### 路径与文件

- 工具里一律 `resolvePath(ctx, path)`，不要 `process.cwd()`、不要自己 `join`。
- 会话/工作目录一律走 `paths.ts`，别在别处拼 `process.dataDir`。
- 不直接 `import fs` 做业务读写——走 `ctx.fs` / `fsOf(ctx)`。
  只有四处直接 `import fs/promises`：`fs.ts`（它就是那个实现）、`config.ts`（`.env`）、
  `session.ts`（会话）、`providers.ts`（`provider.json`）——它们跑在存储层，不在工具层。

### 文件名

测试文件的主题名跟源码文件名一致（`tools.ts` ↔ `tests/tools.test.ts`）。
保持这个映射比统一大小写重要。

## 加东西的检查清单

**加一个工具**：见 [工具系统 · 加一个工具](./tools.md#加一个工具)。

**加一个配置项**：

1. `src/config.ts` 的 `Config` 接口加字段。
2. `DEFAULTS` 加默认值。
3. `resolveConfig` 里加一行（字符串用 `str`，数字用 `num`）。
4. `.env.example` 补注释掉的示例。
5. [配置文档](./configuration.md#环境变量全表) 的表里补一行。
6. `tests/config.test.ts` 补一条——尤其是它不是字符串的时候。

**加一个事件类型**：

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

## 文档里的图

`docs/` 的流程图与时序图一律用 mermaid，**不用文本块画图**。

改完图必须验证两件事，缺一不可：

1. **能解析。** mermaid 12 的 `mermaid.parse()` 不抛错。
2. **能渲染。** `mermaid.render()` 产出 `<svg>`，且不是它自己的错误图
   （mermaid 会把语法错误画成一张 error 图，而不是抛错——只看 parse 会漏掉）。
   测试与实现见 [发布记录 · 文档校验](./release-notes.md#文档校验)。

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

Node 20 在 runner 上已弃用，别降回去。
本地能过 CI 的最小验证就是上面「四套检查」的前三条。

## 提交与发布

见 [发布记录](./release-notes.md)。
