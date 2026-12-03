# pi-agent 工具清单 × deepseek-harness cordis 插件对照

> 本文只回答一件事：pi 的 coding-agent 有哪些工具/能力，
> deepseek-harness 里每一个对应的 cordis 插件叫什么、在哪个包组。
>
> 采样：源仓库 GitHub API + jsDelivr 镜像，2026-12-03。
> `deepseek-harness@master` = `841f76d3c5`（2026-11-28），`pi@main` = `6f88a03e40`（2026-12-03）。
> 网络受限，未做完整 clone；结论来自两仓库的官方文档、生成目录（`docs/tool-catalog.md`、
> `packages/README.md`、各组 README）与工具源码（`packages/coding-agent/src/core/tools/*.ts`）。

## 0. 一句话结论

- **pi 的模型可见工具一共 8 + 3 个**：内置 8 个（`read` `bash` `powershell` `edit` `write` `grep` `find` `ls`），
  内置扩展 3 个（`codemode` `tool_search` `mcp_*` 一族）。默认只开 `read` `bash` `edit` `write`。
- **deepseek-harness（下称 dsh）把同样的能力拆成了 cordis 插件**，一个工具一个 `tool-*` 包，
  再按能力族（capability seam）配上 provider/backend 包。`docs/tool-catalog.md` 的生成结果是
  **38 个工具包、86 个模型可见工具名**，是 pi 的超集。
- **pi 有、dsh 没有的东西只剩两样**：`ls`（细粒度目录列举）与 `tool_search`（延迟声明工具发现）。
  codemode 的并发/只回传输出语义由 dsh 的 `run_code`（TypeScript PTC）覆盖，实现语言不同但用途相同（见 §6）。
- **映射表在 §2**，一工具一行：pi 名 → dsh 插件包 → dsh 模型可见工具名。

## 1. pi 的工具清单（核对结果）

### 1.1 内置工具（`packages/coding-agent/src/core/tools/index.ts`）

| 工具 | 参数 | 关键行为 | 源码 |
|---|---|---|---|
| `read` | `path`,`offset?`,`limit?` | 文本与图片（jpg/png/gif/webp/bmp）同一工具；文本截断到 2000 行 / 50KB；图片作为附件下发 | `tools/read.ts` |
| `bash` | `command`,`timeout?`（秒） | 单次 `spawn` 执行，输出截断后**存临时文件**并给出路径；非零退出码以 `Command exited with code N` 的 **isError 结果**回给模型（codemode 脚本里仍拿到结构化值） | `tools/bash.ts` |
| `powershell` | 同 bash | Windows 方言，与 bash 共用实现 | `tools/powershell.ts` |
| `edit` | `path`,`edits[]{oldText,newText}` | **一次多段**精确文本替换，互不重叠；带 `constrainedSampling` | `tools/edit.ts` |
| `write` | `path`,`content` | 新建或整体覆盖 | `tools/write.ts` |
| `grep` | `pattern`,`path?`,`glob?`,`ignoreCase?`,`literal?`,`context?`,`limit?` | 调打包的 `rg`；遵守 .gitignore；上限 100 条匹配 / 50KB，单行截到 500 字符 | `tools/grep.ts` |
| `find` | `pattern`,`path?`,`limit?` | 调打包的 `fd`；glob 语义 `**`/`*`/`?`；上限 1000 条 | `tools/find.ts` |
| `ls` | `path?`,`limit?` | 目录列举，`/` 后缀标目录，含 dotfiles，上限 500 条 | `tools/ls.ts` |

公共设施：`truncate.ts`（`truncateHead/Tail/Line`，2000 行 / 50KB）、`output-accumulator.ts`、
`tool-definition-wrapper.ts`（`ToolDefinition` → `AgentTool`）、`file-mutation-queue.ts`（同文件串行写）、
`path-utils.ts`（`@` 前缀剥离、cwd 解析）。

### 1.2 内置扩展工具（默认关闭）

| 工具 | 何时出现 | 作用 | 源码 |
|---|---|---|---|
| `codemode` | `defaultTools`/`--tools` 显式开，或 MCP server 的 `codemode` exposure | 模型写 JS，在 QuickJS 沙箱里按 `tools.<name>(args)` 调别的工具，可 `Promise.allSettled` 并发、过滤大输出；全局还有 `searchTools`/`describeTool`/`models`/`store` | `docs/codemode.md` |
| `tool_search` | 显式开，或 MCP 的 `deferred` exposure | 对**未声明**的工具做 BM25 检索，把命中的声明到下一轮 | `docs/cli.md#tools` |
| `mcp__<server>__<tool>` | 连接了 MCP server | 每个 server 工具一个名字；exposure 决定 `direct` / `codemode` / `deferred` | `docs/mcp.md` |
| `list_mcp_resources` 等 3 个 | MCP 内建资源 | 资源模板/列表/读取 | `docs/mcp.md` |

### 1.3 不算"工具"但同等重要的模型面

- 系统提示贡献 `promptSnippet` + `promptGuidelines`（每个工具自带），启动横幅列出加载的指令与资源。
- `extensions`：进程内 TS 模块，可注册工具/命令/快捷键/provider/事件/渲染器（`docs/extensions.md`）。
- `skills`：`SKILL.md` 目录，启动只放 name+description，用时再读全文（`docs/skills.md`）。
- `prompt templates`、`themes`、`Pi packages`（npm/git 分发）。
- 斜杠命令：`/model` `/thinking` `/tree` `/fork` `/clone` `/compact` `/resume` `/export` `/share` `/mcp` `/reload` 等。

## 2. 一工具一行的对照表（核心交付物）

"dsh 插件"列是 `packages/` 下的 npm 包名（`@deepseek-ai/dsh-` 前缀省略）；
"dsh 工具名"列是模型实际看到的 `ctx.tools` 注册名。

| # | pi 工具 | dsh 插件 | dsh 工具名 | 差异要点 |
|---|---|---|---|---|
| 1 | `read` | `fs/tool-fs` | `read` | dsh 多出 `readLimit`/`readMaxBytes` 配置、分页 footer、流式读取大文件 |
| 2 | `read`（图片） | `fs/tool-fs` + `attachment/attachment-local` | `read_image` | dsh 拆成独立工具；需 attachment store + 图片模型路由 |
| 3 | `write` | `fs/tool-fs` | `write` | 一致；dsh 可选 read-before-write 策略 |
| 4 | `edit` | `fs/tool-fs` | `edit` | pi 是 `edits[]` 多段，dsh 是 `old_string`/`new_string`/`replace_all` 单段 |
| 5 | —（pi 无） | `fs/tool-fs` | `apply_patch` | Codex 风格补丁，跨文件增删改移；`applyPatch` 默认跟随 `edit` |
| 6 | —（pi 无） | `fs/tool-str-replace-editor` | `str_replace_editor` | `view`/`create`/`str_replace`/`insert`，Claude Code 风格替代编辑面 |
| 7 | `grep` | `fs/tool-fs-search` | `grep` | 都走打包的 ripgrep；dsh 的 `include` 只有一个 glob、不支持否定 |
| 8 | `find` | `fs/tool-fs-search` | `glob` | 语义等价，名字不同；dsh 上限 100 条并按顶层条目采样 |
| 9 | `ls` | **无直接对应** | — | 最接近的是 `fs/tool-fs-search` 的 `glob` 或 `host` 侧 `ui-sidebar-files`（非模型工具） |
| 10 | `bash` | `shell/tool-bash` + `shell/bash-local` 或 `shell/bash-sandbox` | `bash` | dsh 有 `workdir`、`run_in_background`、`timeoutMs`、`DSH_*` 环境、`description` 必填、沙箱升级 |
| 11 | `powershell` | `shell/tool-pwsh` + `shell/pwsh-local`/`pwsh-sandbox` | `pwsh` | 一致；名字是 `pwsh` |
| 12 | —（pi 无） | `shell/tool-bash-persistent` + `terminal/terminal` + `terminal/terminal-bash` | `bash`（别名，PTY） | 持久会话：cwd/env/子进程跨调用保留；与 #10 互斥装载 |
| 13 | —（pi 无） | `shell/tool-pwsh-persistent` | `pwsh`（PTY） | Windows 侧持久会话 |
| 14 | —（pi 无） | `experimental/tool-terminal` + `terminal/terminal` | `terminal_open` `terminal_send` `terminal_read` `terminal_list` `terminal_close` `terminal_signal` | 6 个显式 PTY 工具，可交互、可后台 |
| 15 | `bash` 的后台能力（pi 靠 `command &`） | `jobs/jobs` + `jobs/jobs-local` + `jobs/tool-jobs` | `job_output` `job_list` `job_kill` | 通用后台 Job：bash/PTY send 都登记；完成通知回注 owning agent |
| 16 | `codemode` | `core/tool-registry-ptc` + `ptc-runtime/ptc-runtime` + `ptc-runtime/ptc-runtime-node` | `run_code` | dsh 是 **TypeScript** 程序体、进程内 PTC 运行时；pi 是 QuickJS + JS 脚本 |
| 17 | —（pi 无） | `core/tool-registry-native` | —（注册表根） | 普通工具注册表；与 #16 二选一作为 root |
| 18 | `tool_search` | **无直接对应** | — | dsh 用 `extensions` 的运行时挂载 + 预设/作用域做工具可见性，没有 BM25 延迟发现 |
| 19 | `mcp__*` | `mcp/mcp-client` + `mcp/mcp-resources`（+ `mcp/mcp-manager` `mcp/mcp-account`） | `list_mcp_resources` `list_mcp_resource_templates` `read_mcp_resource` + 各 server 工具 | dsh 的 server 工具直接进注册表；pi 有 `direct/codemode/deferred` 三档 exposure |
| 20 | —（pi 无） | `web/tool-web` + `web/web` + `web/web-search-deepseek`/`web-deepseek-api`/`web-fetch-http` | `web_search` `web_fetch` | pi 没有联网工具，只有 `!command` 与扩展 |
| 21 | —（pi 无） | `subagent/tool-subagent` + `subagent/subagent` + spawn/fork/acp/codex/claude-code/dsh-sdk 各 backend | `subagent`、`subagent_fork`（别名，`toolName` 可配） | pi 明确"不含 sub-agents"，靠扩展示例实现 |
| 22 | —（pi 无） | `subagent/tool-subagent-control` | `list_agents` `send_message` `wait_agent` `interrupt_agent` | agent 树控制 |
| 23 | —（pi 无） | `team/agent-team` + `team/tool-agent-team` | `team_task_create` `team_task_get` `team_task_list` `team_task_update` | 共享任务板 |
| 24 | —（pi 无） | `todo/tool-todo` | `todo_write` | 会话级待办；UI 渲染清单 |
| 25 | —（pi 无） | `plan/plan-mode` | `exit_plan_mode` | `/plan` 进入计划模式，评审后退出 |
| 26 | —（pi 无） | `goal/goal` + `tool-goal` + `goal-round-driver` + `command-goal` | `create_goal` `get_goal` `update_goal` | 跨轮目标持久化 |
| 27 | —（pi 无） | `schedule/tool-schedule` + `schedule/schedule` | `schedule_create` `schedule_edit` `schedule_list` `schedule_view` | RFC 5545 周期任务 |
| 28 | `skills`（读 SKILL.md） | `skill/skill` + `skill/skill-filesystem` + `skill/tool-skill` | `skill` | 一致；dsh 另有 `skill-office`、`upstream-skills` |
| 29 | `extensions` | `extensions`（运行时自改：挂/卸载插件）+ `boot/plugin-manager` + `preset/agent-preset-registry` | `plugin_manager` `cordis_inspect` `plugin_market` | dsh 把扩展做成**运行时可写的 cordis 树**，pi 是启动时加载 TS 模块 |
| 30 | —（pi 无） | `interaction/tool-ask-user` + `interaction/user-questions` | `ask_user_question` | 模型主动问人 |
| 31 | —（pi 无） | `interaction/user-approval` + `interaction/permission-presets` | —（管线策略） | `tools/pre-execute` 里的一次性批准 |
| 32 | —（pi 无） | `deliverables/tool-present` | `present` | 声明最终交付文件 |
| 33 | —（pi 无） | `document/tool-document` | `document_convert` `document_recalculate` `document_render` | Office 文档工具（需 Office skill） |
| 34 | —（pi 无） | `lsp/tool-lsp` + `lsp/lsp-stdio` | `lsp` | 定义/引用/实现/hover |
| 35 | —（pi 无） | `session-query/tool-session-list` | `list_session` `list_workspace` | 会话/工作区枚举 |
| 36 | —（pi 无） | `session-query/tool-session-query`（实验） | `session_search` `session_trace` `session_event_read` `session_event_search` `session_event_trace` | 全文检索历史会话 |
| 37 | —（pi 无） | `session/tool-session-control` | `session_send_message` | 给别的会话发消息 |
| 38 | —（pi 无） | `web/tool-cordis`…（见 §3） | — | 见 §3 工具包全表 |

## 3. dsh 工具包全表（`packages/*/tool-*` 及等价注册包，38 个 / 86 个工具名）

> 取自 `docs/tool-catalog.md` 的生成表；"默认装载"指 `dsh-base` 或 `sdk-minimal` 的 cordis.patch.yml 里有这一行。

| 包 | 模型可见工具名 | 默认装载（base / sdk-minimal） |
|---|---|---|
| `fs/tool-fs` | `read` `read_image` `write` `edit` `apply_patch` | ✅ / 部分（sdk-minimal 关 read/write/edit，只开 read_image） |
| `fs/tool-fs-search` | `glob` `grep` | ✅ / ✅（sdk-minimal 未列，见 §5） |
| `fs/tool-str-replace-editor` | `str_replace_editor` | — / — |
| `shell/tool-bash` | `bash` | ✅ / ✅ |
| `shell/tool-pwsh` | `pwsh` | win32 / win32 |
| `shell/tool-bash-persistent` | `bash`（PTY） | — / ✅ |
| `shell/tool-pwsh-persistent` | `pwsh`（PTY） | — / win32 |
| `terminal/tool-terminal`（experimental） | `terminal_*` × 6 | — / — |
| `jobs/tool-jobs` | `job_output` `job_list` `job_kill` | ✅ / — |
| `core/tool-registry-ptc` | `run_code` | ✅（preset 层）/ — |
| `core/tool-registry-native` | 注册表根 | ✅ / ✅ |
| `mcp/mcp-resources` | `list_mcp_resources` `list_mcp_resource_templates` `read_mcp_resource` | ✅ / ✅ |
| `web/tool-web` | `web_search` `web_fetch` | ✅ / — |
| `subagent/tool-subagent` | `subagent`（+ `subagent_fork` 别名） | ✅ / — |
| `subagent/tool-subagent-control` | `list_agents` `send_message` `wait_agent` `interrupt_agent` | ✅ / — |
| `team/tool-agent-team` | `team_task_*` × 4 | ✅ / — |
| `todo/tool-todo` | `todo_write` | ✅ / — |
| `plan/plan-mode` | `exit_plan_mode` | ✅ / — |
| `goal/tool-goal` | `create_goal` `get_goal` `update_goal` | ✅ / — |
| `schedule/tool-schedule` | `schedule_*` × 4 | — / — |
| `skill/tool-skill` | `skill` | ✅ / — |
| `skill/tool-workspace-dependencies` | `load_workspace_dependencies` | — / — |
| `interaction/tool-ask-user` | `ask_user_question` | ✅ / — |
| `deliverables/tool-present` | `present` | ✅ / — |
| `document/tool-document` | `document_*` × 3 | — / — |
| `lsp/tool-lsp` | `lsp` | — / — |
| `session-query/tool-session-list` | `list_session` `list_workspace` | — / — |
| `experimental/tool-session-query` | `session_*` × 5 | — / — |
| `session/tool-session-control` | `session_send_message` | — / — |
| `extensions/…` `boot/plugin-manager` `boot/plugin-market` | `plugin_manager` `plugin_market` `cordis_inspect` | — / — |
| `experimental/browser-use-stagehand-native` | `stagehand_*` × 6 | — / — |
| `connector/im`（`@deepseek-ai/dsh-im`） | `im_*` × 8 | — / — |
| `experimental/tool-worktree` | `enter_worktree` `exit_worktree` | — / — |
| `workflow/tool-workflow` | `workflow` | ✅ / — |
| `experimental/tool-ralph` | `ralph` | — / — |
| `experimental/tool-subagent-oar` | `subagent_oar` | — / — |
| `experimental/terminal-panel` | `user_terminal_list` `user_terminal_read` | — / — |

## 4. 能力族（capability seam）对照

dsh 的"插件"是分层的：**seam（契约）/ provider（实现）/ consumer（工具）**。pi 是一层写死的 TS 实现。
按能力族列一遍，方便按族补：

| 能力族 | dsh 组 | seam | provider/backend | model-facing |
|---|---|---|---|---|
| 文件 | `fs/` | `fs/fs` | `fs-local` `fs-sandbox` `fs-ssh` | `tool-fs` `tool-fs-search` `tool-str-replace-editor` |
| 文件策略 | `fs/` | — | `fs-observation-policy` `fs-patch` | 无 schema 变化，走 `fs/*` 事件 |
| Shell | `shell/` | `shell/shell` | `bash-local` `bash-sandbox` `pwsh-local` `pwsh-sandbox` `shell-env` | `tool-bash` `tool-pwsh` `tool-bash-persistent` `tool-pwsh-persistent` |
| 持久终端 | `terminal/` | `terminal/terminal` | `terminal-bash` | `experimental/tool-terminal` |
| 子进程 | `subprocess/` | `subprocess` | `subprocess-local` `win32-process` `subprocess-ssh` | 由各 consumer 决定 |
| 后台任务 | `jobs/` | `jobs` | `jobs-local` | `tool-jobs` |
| PTC 运行时 | `ptc-runtime/` | `ptc-runtime` | `ptc-runtime-node` | `core/tool-registry-ptc`（`run_code`） |
| Web | `web/` | `web` | `web-search-deepseek` `web-deepseek-api` `web-fetch-http` | `tool-web` |
| MCP | `mcp/` | — | `mcp-client` `mcp-manager` `mcp-account` | `mcp-resources` + server 工具 |
| 技能 | `skill/` | `skill` | `skill-filesystem` `skill-office` `upstream-skills` | `tool-skill` |
| 压缩 | `compaction/` | `compaction` | `compaction-basic` `compaction-tool-result-pruner` `compaction-image-offload` | `command-compact`（`/compact`） |
| 上下文 | `context/` | — | `agent-instructions` `file-reference` `session-reference` `time-context` `tmux-context` | 无工具，注入 user 消息 |
| 沙箱 | `sandbox/` | `sandbox` | `sandbox-local` `sandbox-policy` `sandbox-windows-acl` `sandbox-ssh` | 无工具 |
| 批准/问答 | `interaction/` | `approval` `userQuestions` `commands` | `user-approval` `permission-presets` `action-cards` | `tool-ask-user` |
| 子 agent | `subagent/` | `subagents` | spawn/fork/acp/codex/claude-code/dsh-sdk | `tool-subagent` `tool-subagent-control` |
| 团队 | `team/` | `agentTeams` | `agent-team` | `tool-agent-team` |
| todo | `todo/` | — | — | `tool-todo` |
| 计划 | `plan/` | `planMode` | `plan-mode` | 同上 |
| 目标 | `goal/` | `goals` | `goal` `goal-round-driver` | `tool-goal` `command-goal` |
| 日程 | `schedule/` | `schedule` | `schedule` | `tool-schedule` |
| 交付物 | `deliverables/` | `workspaceChanges` | `workspace-changes` `deliverable-file-references` | `tool-present` |
| 会话 | `session/` | `sessionPersistence` `sessionProjections` | `session-persistence-jsonl/sqlite` `session-projection*` `working-directory` `checkpoint-policy` `title*` | `tool-session-control` |
| 会话检索 | `session-query/` | `sessionQuery` | `session-query-sqlite` `session-log-export` | `tool-session-list` `tool-session-query` |
| 溢出 | `spill/` | `spillStore` | `spill-local` | `spill-policy`（结果改写） |
| 守卫 | `guard/` | — | `repeat-tool-reminder` `timeout-policy` | 管线 around/guard |
| 扩展 | `extensions/` `boot/` `preset/` | `pluginManager` `agentPresets` | `plugin-manager` `plugin-market` `config-editor` `hmr` | `plugin_manager` `plugin_market` `cordis_inspect` |
| 模型 | `llm/` | `llm` | `llm-deepseek-api-key` `llm-deepseek-account` `llm-pi-ai` `llm-retry` `token-meter` | 无工具 |
| 其他 | `account/` `credentials/` `settings/` `storage/` `telemetry/` `identity/` `feedback/` `attachment/` `workspace/` `api/` `typert/` `sdk/` `acp/` `ssh/` `document/` `workflow/` `browser-use/` `computer-use/` `connector/` `host/` `client/` `util/` `test-support/` | 见各组 README | | |

## 5. sdk-minimal 到底装了什么

因为本仓库 `nsh-agent` 的 README 说"照 sdk-minimal 重写"，这份清单以它为准：

`packages/bundle/sdk-minimal/cordis.patch.yml` 一共 37 个 `name:` 行（含平台互斥的两条 PTY 行）：

`sdk-app-startup` `sdk-jsonrpc-server` `deepseek-llm-api-extensions` `session-log-deepseek`
`plugin-package-inventory-deepseek` `deepseek-auth` `llm-deepseek-api-key` `sandbox-local` `fs-local`
`attachment-local` `tool-fs` `working-directory` `session-projection` `token-meter` `compaction-basic`
`compaction-image-offload` `sandbox-policy` `subprocess-local` `terminal` `terminal-bash`×2（bash / pwsh 方言，按平台互斥） `timer` `llm`
`session` `session-title` `system-prompt` `tools` `tool-registry-native` `mcp-resources` `agent`
`llm-retry` `jobs-local` `agent-loop` `tool-bash-persistent` `tool-pwsh-persistent`
`session-persistence-jsonl` `session-checkpoint-policy`

要点（和 pi 的差别集中在这里）：

1. **文件工具只开了 `read_image`**：`tool-fs` 配的是 `read: false, readImage: true, write: false, edit: false`。
   写文件靠 `bash` / PTY。因此 pi 的 `read`/`write`/`edit` 在 sdk-minimal 里没有对等行，
   要补就得把这三个开关打开。
2. **shell 用持久 PTY**（`tool-bash-persistent` + `terminal` + `terminal-bash`），不是一次性 `bash -c`。
3. **没装 `tool-fs-search`**：sdk-minimal 里没有 `glob`/`grep`，pi 有 `grep`/`find`。
4. 没装：`tool-jobs` `tool-web` `tool-skill` `tool-todo` `tool-subagent*` `tool-goal` `tool-agent-team`
   `plan-mode` `tool-ask-user` `tool-present` `tool-document` `tool-lsp` `tool-session-*` `tool-workflow`。
5. 有：`llm-retry` `compaction-basic` `compaction-image-offload` `session-title` `token-meter` `session-checkpoint-policy`。

## 6. 仍然对不上的（dsh 侧缺口）

| pi 有 | dsh 侧现状 | 建议落点 |
|---|---|---|
| `ls` | 无独立工具 | 新增 `fs/tool-fs-list`，或在 `tool-fs-search` 里加 `ls` |
| `tool_search` | 无 BM25 延迟发现 | `core/tools` 已有 `ToolStep` 与注册表，可加一个 `tool-search` consumer |
| codemode 的 QuickJS 沙箱 | `run_code` 是 TypeScript + PTC 进程 | 语义已覆盖（并发、只回传输出），无需补 |
| pi 的 `edits[]` 多段编辑 | `edit` 单段 + `apply_patch` 整体补丁 | 可接受差异 |
| `--no-builtin-tools`/`--tools` 运行时工具选择 | 没有同名的运行期开关；等价手段是**装载期**开关（`tool-fs` 的 `read/write/edit` 等布尔配置）+ `preset`/`agent-tool-presentation` 的按 agent 呈现 | 换实现方式，不是缺口 |

反过来 dsh 有而 pi 没有的（按需取用）：`web_search`/`web_fetch`、`subagent*`、`todo_write`、
`exit_plan_mode`、`goal`、`schedule`、`team_task_*`、`ask_user_question`、`present`、
`document_*`、`lsp`、`session_*`、`job_*`、`terminal_*`、`plugin_manager`、`run_code`。

## 7. 附：本仓库 `nsh-agent` 当前 7 个工具的位置

| 本仓库工具 | 对应 dsh 插件 | 差距 |
|---|---|---|
| `bash`（一次性 `spawn`） | `shell/tool-bash` + `shell/bash-local` | 无后台 job、无 `workdir`、无沙箱 |
| `read`（行号+offset/limit） | `fs/tool-fs` → `read` | 无字节上限、无分页 footer |
| `write` | `fs/tool-fs` → `write` | 基本一致 |
| `edit`（单段替换） | `fs/tool-fs` → `edit` | 基本一致，缺 `replace_all` 之外的补丁能力 |
| `list`（树状列举，depth 1–3） | **无**（最接近 pi 的 `ls`） | dsh 侧没有对应 |
| `grep` | `fs/tool-fs-search` → `grep` | dsh 走打包 ripgrep，本仓库自己扫树 |
| `glob` | `fs/tool-fs-search` → `glob` | 本仓库自己实现 glob，跳过 node_modules 等 |

> 结论：本仓库的工具面 = pi 的 8 个内置工具的子集 + 一个自造 `list`；
> 要往 pi 靠，缺口在 `ls`、`grep`/`glob` 的 ripgrep 实现、以及 `codemode`/`tool_search` 这一类"元工具"。
