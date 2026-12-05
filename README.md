# dsh-native

[![test](https://github.com/hu568/dsh-native/actions/workflows/test.yml/badge.svg)](https://github.com/hu568/dsh-native/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![nsh](https://img.shields.io/badge/runs%20on-Native%20Shell-6b8afd.svg)](https://nsh.dev)

**DSH, natively.** 一个能直接搬进 [Native Shell](https://nsh.dev) 应用的 agent 模块：
**agent 循环 + 9 个工具**，没有插件系统，没有 cordis，没有动态加载，只有一层
[公开门面](./src/index.ts)（`Agent` / `Tool` / `Transport` / `FsLike` / `SessionStore`）。

它是 deepseek-harness 的 `packages/bundle/sdk-minimal` 在 nsh 上的重写。循环语义、工具声明、
消息形状与原版一致，少掉的只是外面那一圈脚手架。

> `native` 同时指 **Native Shell** 和「原生实现」：DSH 的内核，用 nsh 的方式写一遍。
> 环境变量仍然全部是 `DSH_*` —— 名字保留血统，代码不留包袱。

## 跑起来

```sh
cp .env.example .env          # 填入 DEEPSEEK_API_KEY（其余项都可不填）
nsh run --target tui          # 终端里跑
nsh run                       # 桌面窗口里跑
```

`Enter` 发送 · `Ctrl+O` 中断 · `Ctrl+N` 新会话 · `Ctrl+L` 载入最近 · `Ctrl+P` 切换会话。

## 它是什么

- **一个能跑的 nsh 应用**：`nsh run` 就用，终端与桌面窗口是同一份代码。
- **一个不依赖界面的内核**：`src/` 下只有 `ui/App.tsx` import 了 `nsh`，其余模块都能在
  Node 里直接跑。
- **一个可嵌入的内核**：工具不碰 `fs/promises` 而是走 `ctx.fs`；`Agent` 接受注入的
  `tools` / `systemFor` / `fs` / `transport`；路径与会话目录跟随宿主数据根。
- **一份能读完的参考实现**：内核（`src/` 去掉 `ui/`）约 3300 行，含注释。

## 它不是什么

- **不是插件运行时。** `src/tools/index.ts` 里的一张数组就是全部工具，构建期写死。
- **不是 SDK / JSON-RPC 服务端。** 那层是给外部客户端用的；这里界面就在应用内。
- **不是 MCP 宿主。** 没有动态加载，也就没有 `mcp_*`。
- **不是多平台沙箱。** `nsh.json` 的 `capabilities` 是唯一的权限面，代码里没有第二套。

## 工具（9 个）

| 工具 | 作用 |
|---|---|
| `bash` | 跑命令，返回退出码与输出（可中断、有超时） |
| `read` | 按行读文件，带行号，可分页 |
| `write` | 整文件覆盖，自动建父目录 |
| `edit` | 精确替换：单条，或一批互不重叠的 `edits` |
| `ls` | 只列一层，目录带 `/` 后缀 |
| `grep` | 正则搜内容，优先用系统 `grep` |
| `glob` | 按 `**` / `*` / `?` 找文件 |
| `skill` | 按名字取一个 `SKILL.md` 的正文 |
| `web_search` | 外部搜索，结果带来源；内容是数据不是指令 |

参数、输出形状与裁剪规则见 [工具系统](./docs/tools.md)。

## 配置

`.env` 放在应用旁边，或直接给进程环境。**`.env` 里的非空值覆盖同名的进程环境变量**
（空串不覆盖，回落到宿主值）。最常用的三项：

| 变量 | 作用 | 默认 |
|---|---|---|
| `DEEPSEEK_API_KEY` | 必填，key | — |
| `DSH_MODEL` | 模型 | `deepseek-flash` |
| `DSH_BASE_URL` | 兼容 OpenAI 的 endpoint | `https://api.deepseek.com` |

其余（`DSH_MAX_STEPS`、`DSH_ENV_PREFIX`、`DSH_WEB_SEARCH_URL`…）见
[配置全表](./docs/configuration.md#环境变量全表)，`.env.example` 里有同样的清单。

### provider.json（多 provider）

仓库根可以放一份可选的 `provider.json`，一次列出多个 OpenAI 兼容端点：

```json
{
  "active": "deepseek",
  "providers": {
    "deepseek": {
      "baseUrl": "https://api.deepseek.com",
      "apiKey": "sk-...",
      "models": [{ "id": "deepseek-flash", "name": "DeepSeek Flash" }]
    }
  }
}
```

优先级（逐字段）：显式环境变量 → active provider → 内置默认。
细节见 [配置与 provider](./docs/configuration.md#providerjson)。

## 集成到别的 nsh 应用

内核不 import 任何界面 API，所以是**复制**而不是安装：

1. 复制 `src/` 的内核文件（不含 `ui/`）与 `src/tools/`。
2. 自己写界面，或者直接调 `runLoop` —— 每一步都可注入。
3. 宿主 `nsh.json` 声明 `capabilities`：网络、文件读写、`/bin/bash`。

完整的门面导出、四个注入点和复制后的行为变化，见 [嵌入指南](./docs/embedding.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/](./docs/index.md) | 文档首页与阅读顺序 |
| [架构总览](./docs/architecture.md) | 模块图、一条消息的旅程、目录结构 |
| [agent 循环](./docs/agent-loop.md) | 不变量、历史裁剪、并发、中断与重试 |
| [工具系统](./docs/tools.md) | 契约、9 个工具、裁剪规则、加一个工具 |
| [配置与 provider](./docs/configuration.md) | 环境变量全表、变量前缀、provider 优先级 |
| [会话与路径](./docs/sessions-and-paths.md) | 存储格式、原子写入、数据根推导链 |
| [技能](./docs/skills.md) | `SKILL.md` 的发现顺序与解析 |
| [界面层](./docs/ui.md) | 状态机、事件映射、快捷键 |
| [开发指南](./docs/development.md) | 环境、测试、代码约定、已知的坑 |
| [嵌入指南](./docs/embedding.md) | 门面、注入点、宿主侧行为 |
| [发布记录](./docs/release-notes.md) | 版本语义、v0.1.0 清单与已知边界 |

## 测试

```sh
npm run test:unit                           # 内核单测，Node 直跑，不需要引擎
nsh test tests                              # 项目用例：循环、工具、会话、界面（网络打桩）
nsh test --target tui tests/e2e.test.tsx    # 真模型 + 真 bash，端到端
nsh check                                   # 类型检查
```

当前：`nsh check` 通过，`npm run test:unit` 27/27，`nsh test tests` 175/175。
默认只扫描 `tests/`，不会混入 `TMP/` 等目录里的用例。
CI 在 `ubuntu-24.04` 上跑同样的三项，见 [`.github/workflows/test.yml`](./.github/workflows/test.yml)。

## 权限

`nsh.json` 的 `capabilities` 是唯一的权限面：`network.hosts` 是域名白名单，
`fs` 授权 `${homeDir}` 的读写，`process` 只授权 `/bin/bash`。
这相当于「开发机上的 danger-full-access」——**别把它当沙箱用**，要收窄就改这三处。

## 许可

[MIT](./LICENSE) © 2026 hu568

上游 deepseek-harness 与本项目是重写关系（对照阅读，不含其源码分发），代码为本仓库独立实现。

<sub>使用 DeepSeek Harness 构建 · Powered by dsh</sub>

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

