# dsh-native 开发文档

dsh-native 把 DeepSeek Harness 的最小 agent 内核（`packages/bundle/sdk-minimal`）用 [Native Shell](https://nsh.dev) 重写成了 TSX 应用：一个 agent 循环加 10 个工具，一层公开门面，没有插件系统，没有 cordis，没有动态加载。

## 按目的选读

- 读懂它：先看[架构总览](./architecture.md)，再看 [agent 循环](./agent-loop.md)。两篇看完就能在脑子里跑一遍。
- 改它：[开发指南](./development.md) 讲环境、测试、约定和踩过的坑。
- 把它搬进别的应用：[嵌入指南](./embedding.md) 讲门面、注入点和路径语义。

## 目录

| 文档 | 内容 |
|---|---|
| [架构总览](./architecture.md) | 模块图、一条消息的完整旅程、目录结构和各自的责任 |
| [agent 循环](./agent-loop.md) | `runLoop` 的不变量、历史裁剪、并发调用、中断与重试的边界 |
| [工具系统](./tools.md) | 工具契约、10 个工具的参数与输出形状、裁剪规则、加一个工具的做法 |
| [配置与 provider](./configuration.md) | 环境变量全表、`.env` 与变量前缀、`provider.json` 的优先级、凭据文件与 `apiKeyEnv` |
| [会话与路径](./sessions-and-paths.md) | 事件溯源日志、段文件布局、投影与迁移、崩溃修复、数据根与工作目录的推导链 |
| [技能](./skills.md) | `SKILL.md` 的发现顺序、frontmatter 解析、注入 system 的方式 |
| [界面层](./ui.md) | 一个屏幕的状态机、`AgentEvent` 到转录行的映射、快捷键 |
| [开发指南](./development.md) | 环境准备、四套测试命令、代码约定、发布流程 |
| [嵌入指南](./embedding.md) | 门面导出的每个符号、宿主如何注入、复制进宿主后的行为变化 |
| [发布记录](./release-notes.md) | 版本语义、各版清单与已知边界 |

## 一次请求走过的路

```mermaid
flowchart LR
    U["用户输入"] --> A["Agent.run"]
    A --> L["runLoop"]
    L -->|chat| C["client.ts"]
    P["providers.ts<br/>端点 / 模型 / key"] --> C
    C --> S["SSE"]
    S --> R["ChatResult"]
    R --> L
    L -->|runTool| T["10 个工具之一"]
    T -->|字符串结果回填| L
    L --> E["AgentEvent"]
    E --> UI["UI 的转录行 / 宿主自己订阅"]
```

## 设计前提

读任何一篇之前先记住这五条，它们贯穿全部代码：

1. 工具集是构建期写死的数组，在 `src/tools/index.ts`。没有发现机制，没有注册表服务，没有 `mcp_*`。
2. 权限只有 `nsh.json` 的 `capabilities` 一处。代码里没有第二套沙箱。
3. 内核不 import 界面 API。`src/` 下只有 `ui/App.tsx` 碰 `nsh`，其余模块都能用 Node 直接跑。
4. 工具失败是结果，不是异常。任何工具错误都变成一条 `Error: …` 的 toolResult，循环继续。
5. 路径跟着宿主数据根走。复制进宿主后不往它的源码树里写文件。

## 相关文档

- [README](../README.md)：面向使用者的介绍、快速开始、与上游 sdk-minimal 的对照
- [LICENSE](../LICENSE)：MIT
- `PLAN/`：本地计划与调研笔记，已在 `.gitignore` 里，所以没有链接
