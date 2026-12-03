# deepseek-harness 包索引（按组）

> 调研产物，来源 `packages/README.md` 与各组 `README.md`（`deepseek-harness@841f76d3c5`，2026-11-28）。
> 用途：给"要往 pi 靠"的对照找落点。包名一律省略 `@deepseek-ai/dsh-` 前缀。

## 一、按能力的组（会注册工具或服务的）

| 组 | 角色 | 包 |
|---|---|---|
| `core` | 产品 API 脊柱：会话日志、系统提示、工具注册表、Agent 契约、默认循环 | `scope` `session` `system-prompt` `tools` `agent-tool-presentation` `agent` `agent-default-model` `agent-loop` |
| `fs` | 文件能力族 | `fs` `fs-local` `fs-sandbox` `fs-patch` `fs-observation-policy` `tool-fs` `tool-fs-search` `tool-str-replace-editor` |
| `shell` | Bash 能力族 | `shell` `bash-local` `bash-sandbox` `pwsh-local` `pwsh-sandbox` `shell-env` `tool-bash` `tool-bash-persistent` `tool-pwsh` `tool-pwsh-persistent` |
| `terminal` | 持久 PTY | `terminal` `terminal-bash` |
| `subprocess` | 子进程服务 | `subprocess` `subprocess-local` `win32-process` |
| `jobs` | 后台任务 | `jobs` `jobs-local` `tool-jobs` |
| `ptc-runtime` | PTC 执行 | `ptc-runtime` `ptc-runtime-node` |
| `sandbox` | 进程围栏 | `sandbox` `sandbox-local` `sandbox-policy` `sandbox-windows-acl` |
| `web` | 联网 | `web` `web-search-deepseek` `web-deepseek-api` `web-fetch-http` `tool-web` |
| `mcp` | MCP | `mcp-client` `mcp-manager` `mcp-resources` `mcp-account` |
| `skill` | 技能 | `skill` `skill-filesystem` `skill-office` `tool-skill` `tool-workspace-dependencies` |
| `compaction` | 压缩 | `compaction` `compaction-basic` `compaction-tool-result-pruner` `compaction-image-offload` `command-compact` |
| `context` | 请求上下文 | `agent-instructions` `session-reference` `file-reference` `file-reference-local` `time-context` `tmux-context` `harness-dev-context` |
| `lsp` | 代码导航 | `lsp` `lsp-stdio` `tool-lsp` |
| `subagent` | 子 agent | `subagent` `subagent-spawn-in-process` `subagent-fork-in-process` `subagent-acp` `subagent-codex` `subagent-claude-code` `subagent-dsh-sdk` `tool-subagent` `tool-subagent-control` |
| `team` | 团队任务板 | `agent-team` `tool-agent-team` |
| `todo` | 待办 | `tool-todo` |
| `plan` | 计划模式 | `plan` `plan-mode` |
| `goal` | 目标 | `goal` `goal-round-driver` `tool-goal` `command-goal` |
| `schedule` | 定时 | `schedule` `tool-schedule` |
| `deliverables` | 交付物 | `deliverable-file-references` `tool-present` `workspace-changes` |
| `document` | Office 文档 | `tool-document` 及 Kit 解析相关包 |
| `spill` | 溢出存储 | `spill` `spill-local` `spill-policy` |
| `guard` | 循环卫生 | `repeat-tool-reminder` `timeout-policy` |
| `interaction` | 人机协作面 | `commands` `user-approval` `permission-presets` `user-questions` `tool-ask-user` `action-cards` |
| `extensions` | 运行时自改 | 挂/卸载插件、live 检查 |
| `workflow` | 工作流 | `workflow` `workflow-ptc` `tool-workflow` |
| `browser-use` / `computer-use` | 命名 provider 注册 | 各 1 包 |
| `connector` | 三方连接器 | `cli-account` `dingtalk` `feishu` `linear` `notion` `tencent-docs` `tencent-meeting` `upstream-skills` `wecom` |
| `ssh` | 远程 | `ssh` `ssh-helper-runtime` `fs-ssh` `subprocess-ssh` `sandbox-ssh` |

## 二、数据与基础设施组

| 组 | 包 |
|---|---|
| `session` | `session-persistence` `session-persistence-jsonl` `session-persistence-sqlite` `session-checkpoint-policy` `session-projection` `session-projection-cache` `session-stats` `session-turn-outline` `session-title` `session-title-llm` `session-title-first-prompt-llm` `session-log-deepseek` `session-telemetry` `session-telemetry-otel` `session-format`（+ v0→v1 … v3→v4 四个迁移包）`session-format-catalog` `working-directory` `message-quotes` `tool-session-control` |
| `session-query` | `session-query` `session-query-sqlite` `session-log-export` `tool-session-list` |
| `storage` | `storage` `storage-json` `storage-sqlite` `storage-domain` |
| `settings` | `settings` |
| `credentials` | `credentials` `credentials-local` `authorization` |
| `account` | `account` `deepseek-account` `deepseek-auth` `credentials` |
| `attachment` | `attachment` `attachment-local` |
| `workspace` | `workspace` |
| `api` | `api-gateway` 及 session/terminal/workspace/settings/job 各 controller、`remote-access` `remotes` `workspace-files` |
| `typert` | `protocol` `registry` `loader` `generator` |
| `llm` | `llm` `llm-deepseek`(`-api-key`/`-account`) `llm-pi-ai` `llm-retry` `token-meter` `deepseek-llm-api-extensions` `plugin-package-inventory-deepseek` |
| `sdk` | `protocol` `client` `server` |
| `acp` | ACP 服务端 |
| `boot` | `app-boot` `cmdline` `hmr` `config-editor` `plugin-manager` `plugin-market` |
| `preset` | `agent-preset-registry` |
| `telemetry` | `otel` |
| `identity` | `anonymous-user-id` |
| `feedback` | `command-feedback` `message-feedback` |
| `util` | 23 个低层工具包，含 `ripgrep` `text-search` `timeout` `retention` `official-bundles` `home-paths` 等 |
| `test-support` | `session-snapshot` `agent-loop-testkit` `tool-testkit` `client-runtime` `remote-mock` `loader-smoke` `llm-mock-server` `llm-replay` |
| `experimental` | 40+ 可选包，含 `tool-terminal` `tool-session-query` `tool-ralph` `tool-worktree` `tool-subagent-oar` `terminal-panel` `hooks-claude-code` `hooks-codex` `webhook*` `speech-to-text*` `translator` 等 |

## 三、bundle 组：可安装的 profile 层

| 包 | 作用 |
|---|---|
| `base` | `web`/`headless`/`sdk`/`acp` 的共享首层：模型适配器、工具、持久化、沙箱与批准策略、设置、凭据、遥测 |
| `web-app` | 浏览器应用 |
| `headless` | 一次性运行，无服务 |
| `sdk-app` | SDK JSON-RPC 服务 |
| `acp-app` | 自动化 ACP 服务 |
| `sdk-minimal` | **不叠 base** 的独立最小树（见 06 号文件的 §5） |

启动器 `dsh` 的 profile：`web` `headless` `sdk` `sdk-minimal` `acp`；`desktop` 由 Electron 独占；
`tui` 不是仓库内置 profile（`apps/cli/README.md` 只把它当作用户自装插件的示例）。

## 四、应用

| 目录 | 作用 |
|---|---|
| `apps/cli` | `dsh` 唯一受支持的 Node 启动器 |
| `apps/web` | Web 前端宿主 |
| `apps/desktop` / `desktop-host` / `desktop-publisher` | Electron 桌面 |
| `apps/plugin-market-generator` | 插件市场索引生成 |

> 注意：本仓库 `nsh-agent` 的 README 里把 `pty` `terminal-bash` `sandbox-policy` `working-directory`
> 等行当成了 sdk-minimal 的一部分——核对结果无误，这些行确实在
> `packages/bundle/sdk-minimal/cordis.patch.yml` 里，只是有的行 `disabled` 依赖平台。
