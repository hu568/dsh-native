# dsh-native 开发文档

**DSH, natively.** 一个能直接搬进 [Native Shell](https://nsh.dev) 应用的 agent 模块：
agent 循环 + 9 个工具，没有插件系统，没有 cordis，没有动态加载，只有一层公开门面。

这份文档写给三种人：

- **想读懂它的人**：按 [架构总览](./architecture.md) → [agent 循环](./agent-loop.md) 的顺序读，
  两个文件看完就能在脑子里跑起来。
- **想改它的人**：[开发指南](./development.md) 讲环境、测试、约定和踩过的坑。
- **想把它搬进别人应用的人**：[嵌入指南](./embedding.md) 讲门面、注入点和路径语义。

## 目录

| 文档 | 内容 |
|---|---|
| [架构总览](./architecture.md) | 模块图、一条消息的完整旅程、目录结构和它们各自的责任 |
| [agent 循环](./agent-loop.md) | `runLoop` 的不变量、历史裁剪、并发调用、中断与重试的边界 |
| [工具系统](./tools.md) | 工具契约、9 个工具的参数与输出形状、裁剪规则、加一个工具的做法 |
| [配置与 provider](./configuration.md) | 环境变量全表、`.env` 与变量前缀、`provider.json` 的优先级、凭据文件与 `apiKeyEnv` |
| [会话与路径](./sessions-and-paths.md) | 会话存储格式、原子写入、数据根与工作目录的推导链 |
| [技能](./skills.md) | `SKILL.md` 的发现顺序、frontmatter 解析、注入 system 的方式 |
| [界面层](./ui.md) | 一个屏幕的状态机、`AgentEvent` 到转录行的映射、快捷键 |
| [开发指南](./development.md) | 环境准备、四套测试命令、代码约定、发布流程 |
| [嵌入指南](./embedding.md) | 门面导出的每个符号、宿主如何注入、复制进宿主后的行为变化 |
| [发布记录](./release-notes.md) | 版本语义、各版清单与已知边界 |

## 一句话版本

```mermaid
flowchart LR
    U["用户输入"] --> A["Agent.run"]
    A --> L["runLoop"]
    L -->|chat| C["client.ts"]
    P["providers.ts<br/>端点 / 模型 / key"] --> C
    C --> S["SSE"]
    S --> R["ChatResult"]
    R --> L
    L -->|runTool| T["9 个工具之一"]
    T -->|字符串结果回填| L
    L --> E["AgentEvent"]
    E --> UI["UI 的转录行 / 宿主自己订阅"]
```

## 设计前提（读任何文档前先记住）

1. **工具集是构建期写死的数组**，在 `src/tools/index.ts`。没有发现、没有注册表服务、没有 `mcp_*`。
2. **只有 nsh 的 `nsh.json` 一套权限面**。代码里没有第二套沙箱。
3. **内核不 import 界面 API**。`src/` 下只有 `ui/App.tsx` 碰 `nsh`，其余都能在 Node 里直跑。
4. **工具失败是结果，不是异常**。任何工具错误都变成一条 `Error: …` 的 toolResult，循环继续。
5. **一切路径跟着宿主数据根走**。复制进宿主后不往它的源码树里写文件。

## 相关文档

- [README](../README.md)：面向使用者的介绍、快速开始、与上游 sdk-minimal 的对照
- [LICENSE](../LICENSE)：MIT
- `PLAN/`：本地计划与调研笔记，**不入库**（`.gitignore` 里），所以没有链接。
