# dsh-native

[![test](https://github.com/hu568/dsh-native/actions/workflows/test.yml/badge.svg)](https://github.com/hu568/dsh-native/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![nsh](https://img.shields.io/badge/runs%20on-Native%20Shell-6b8afd.svg)](https://nsh.dev)

把 DeepSeek Harness 的最小 agent 内核（`packages/bundle/sdk-minimal`）用 [Native Shell](https://nsh.dev) 重写了一遍：一个 agent 循环，10 个内置工具，终端和桌面窗口跑同一份代码。循环语义、工具声明、消息格式都对着原版来，去掉的是外面那圈脚手架——没有插件系统，没有 cordis，没有动态加载，也没有对外的 SDK / JSON-RPC 服务，界面就在应用里。

对外只有 [src/index.ts](./src/index.ts) 一个口子（`Agent` / `Tool` / `Transport` / `FsLike` / `SessionStore` 等），想搬进自己的 nsh 应用从这里拿。环境变量前缀沿用了 `DSH_`，没改。

## 跑起来

```sh
cp .env.example .env   # 填 DEEPSEEK_API_KEY，其他都能空着
nsh run --target tui   # 终端里跑
nsh run                # 桌面窗口里跑
```

快捷键：`Enter` 发送，`Ctrl+O` 中断，`Ctrl+N` 新会话，`Ctrl+L` 载入最近会话，`Ctrl+P` 切换会话。

## 结构

`src/` 里只有 `ui/App.tsx` import 了 nsh 的界面 API，其余都是能在 Node 里直接跑的普通模块。工具不直接碰 `fs/promises`，走注入的 `ctx.fs`；`Agent` 的 tools、system prompt、fs、transport 都可以替换；路径和会话目录跟随宿主数据根。

所以嵌进别的应用的方式是复制文件，不是装依赖：把 `src/` 的内核（不含 `ui/`）和 `src/tools/` 拿过去，自己写界面或直接调 `runLoop`，宿主 `nsh.json` 里声明网络、文件读写、命令执行三类 capability。细节见 [docs/embedding.md](./docs/embedding.md)。

会话存储是三件套：`session.ts`（门面：目录与记录 API）、`session-store.ts`（header + 段文件持久化、旧格式迁移）、`session-log.ts`（事件模型与投影）。保存只追加新事件，已有记录不再整文件重写；旧的 `<id>.json` 会在首次载入时迁移。详见 [docs/sessions-and-paths.md](./docs/sessions-and-paths.md)。

内核（`src/` 去掉 `ui/`）六千多行，含注释，想通读一遍不算费劲。

## 内置工具

| 工具 | 干什么 |
|---|---|
| `bash` | 跑 shell 命令，返回退出码和输出，有超时，可中断；用哪个 shell 由宿主的权限清单决定 |
| `pwsh` | 跑 PowerShell 命令，同一个返回形状；Windows 上没有 bash 时用它 |
| `read` | 按行读文件，带行号，可分页 |
| `write` | 覆盖写整个文件，自动建父目录 |
| `edit` | 精确替换，支持一次传多段互不重叠的 `edits` |
| `ls` | 只列一层，目录名带 `/` 后缀 |
| `grep` | 正则搜内容，优先调系统 `grep` |
| `glob` | 按 `**` / `*` / `?` 找文件 |
| `skill` | 按名字读某个 `SKILL.md` 的正文 |
| `web_search` | 外部搜索，结果带来源 |

工具就这些，`src/tools/index.ts` 里一个数组写死，构建期确定，没有运行时加载，也没有 `mcp_*`。参数、输出形状和裁剪规则见 [docs/tools.md](./docs/tools.md)。

POSIX 与 Windows 跑同一份代码、同一份测试基线：路径分隔符与盘根、哪个 shell 能启动、命令怎么算结束，各自收在 `src/fs.ts`、`src/paths.ts`、`src/tools/exec.ts`、`src/tools/pwsh-exec.ts` 里，没有第二套平台分支。

## 配置

`.env` 放在应用旁边，或者直接设进程环境变量。注意 `.env` 里的非空值会覆盖同名的进程环境变量（空串不覆盖）。

常用的就三个：

| 变量 | 说明 | 默认 |
|---|---|---|
| `DEEPSEEK_API_KEY` | key（也可以不放 `.env`，见下） | — |
| `DSH_MODEL` | 模型 | `deepseek-flash` |
| `DSH_BASE_URL` | OpenAI 兼容 endpoint | `https://api.deepseek.com` |

key 也可以不进 `.env`：写进宿主的私有凭据文件，配置里只留**变量名**。

```yaml
# <数据根>/.credentials.yaml
version: 1
refs:
  DEEPSEEK_API_KEY: sk-...
```

然后在 `provider.json` 里写 `"apiKeyEnv": "DEEPSEEK_API_KEY"` 而不是明文 `apiKey`。
改这个文件，下一轮请求就生效，不用重启；配置文件因此可以放心同步。
细节与权限边界见 [docs/configuration.md](./docs/configuration.md#凭据文件与引用)。

其余（`DSH_MAX_STEPS`、`DSH_ENV_PREFIX`、`DSH_WEB_SEARCH_URL` 等）在 `.env.example` 里有完整清单，说明见 [docs/configuration.md](./docs/configuration.md)。

要同时配多个 provider，在仓库根放一份可选的 `provider.json`：

```json
{
  "active": "deepseek",
  "providers": {
    "deepseek": {
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "models": [{ "id": "deepseek-flash", "name": "DeepSeek Flash" }]
    }
  }
}
```

逐字段的取值顺序：显式环境变量 → active provider → 内置默认。
key 单独一条路：`apiKeyEnv` 写了的引用必须先解析成功，否则请求前直接报错。
不想改文件就 `DSH_PROVIDER=openai` 临时换一个条目。

## 测试

```sh
npm run test:unit                          # 内核单测，Node 直跑，不需要 nsh 引擎
nsh test tests                             # 项目用例：循环、工具、会话、界面（网络打桩）
nsh test --target tui tests/e2e.test.tsx   # 端到端，真模型 + 真 bash
nsh check                                  # 类型检查
```

测试只扫 `tests/`，不会把 `TMP/` 之类的目录卷进来。CI 在 ubuntu-24.04 上跑同样的几项，见 [test.yml](./.github/workflows/test.yml)；Windows 上跑的是同一份基线，跨平台差异收在 [docs/development.md](./docs/development.md#测试基线) 的那张表里。

## 权限

`nsh.json` 的 `capabilities` 是全部权限来源：`fs` 放开仓库目录、`${homeDir}`、`${pluginDir}` 读写，`process.execute` 放行 `/bin/bash` 与 `bash` / `sh` / `pwsh` / `pwsh.exe` / `powershell` / `powershell.exe` 这些裸名字，`process.env` 按名申请 `PATH`、`HOME`、`ProgramFiles` 等 10 个变量，`network.hosts` 是 34 条域名的白名单。这份配置基本等于开发机全权限，别当沙箱用；要收紧就改这一个文件。

`process.execute` 是精确匹配，裸名字由 nsh 经宿主 `PATH` 解析；清单里不能混入某一平台的绝对路径（Linux 上只要有一条不是绝对路径，nsh 会丢掉整个 `capabilities.process`），所以 Windows 的 Git bash / PowerShell 绝对路径只留在本机清单里。

## 文档

- [docs/index.md](./docs/index.md)：总入口和阅读顺序
- [架构总览](./docs/architecture.md) · [agent 循环](./docs/agent-loop.md) · [工具系统](./docs/tools.md)
- [配置与 provider](./docs/configuration.md) · [会话与路径](./docs/sessions-and-paths.md) · [技能](./docs/skills.md)
- [界面层](./docs/ui.md) · [开发指南](./docs/development.md) · [嵌入指南](./docs/embedding.md) · [发布记录](./docs/release-notes.md)

## License

[MIT](./LICENSE) © 2026 hu568

上游 deepseek-harness 与本项目是重写关系，代码为本仓库独立实现，不含其源码分发。

<sub>使用 DeepSeek Harness 构建 · Powered by dsh</sub>

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
