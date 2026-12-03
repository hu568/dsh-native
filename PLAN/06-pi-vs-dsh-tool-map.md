# pi-agent 工具清单 × deepseek-harness cordis 插件对照

> 本文只回答一件事：pi 的 coding-agent 有哪些工具/能力，
> deepseek-harness 里每一个对应的 cordis 插件叫什么、在哪个包组。
>
> 采样：源仓库 GitHub API + jsDelivr 镜像，2026-12-03。
> `deepseek-harness@master` = `841f76d3c5`（2026-11-28），`pi@main` = `6f88a03e40`（2026-12-03）。
> 网络受限，未做完整 clone；结论来自两仓库的官方文档、生成目录（`docs/tool-catalog.md`、
> `packages/README.md`、各组 README）与工具源码（`packages/coding-agent/src/core/tools/*.ts`）。
>
> **NSH 实现状态（2026-12-03 回写）**：本仓库 `nsh-agent` **只对齐 pi 的工具面**——
> §1 的 8 个内置工具 + 3 个内置扩展。**pi 没有、dsh 有的超集一律不实现**
> （web、subagent、team、goal、schedule、jobs、document、lsp、会话控制等），
> 因此 §2/§3 中 `—（pi 无）` 的行没有"NSH 实现状态"标注，也不在实现范围内；
> dsh 侧的缺口分析（§6）保留原样，只作参考。逐项结论见 §8。

## 0. 一句话结论

- **pi 的模型可见工具一共 8 + 3 个**：内置 8 个（`read` `bash` `powershell` `edit` `write` `grep` `find` `ls`），
  内置扩展 3 个（`codemode` `tool_search` `mcp_*` 一族）。默认只开 `read` `bash` `edit` `write`。
- **deepseek-harness（下称 dsh）把同样的能力拆成了 cordis 插件**，一个工具一个 `tool-*` 包，
  再按能力族（capability seam）配上 provider/backend 包。`docs/tool-catalog.md` 的生成结果是
  **38 个工具包、86 个模型可见工具名**，是 pi 的超集。
- **pi 有、dsh 没有的东西只剩两样**：`ls`（细粒度目录列举）与 `tool_search`（延迟声明工具发现）。
  codemode 的并发/只回传输出语义由 dsh 的 `run_code`（TypeScript PTC）覆盖，实现语言不同但用途相同（见 §6）。
- **映射表在 §2**，一工具一行：pi 名 → dsh 插件包 → dsh 模型可见工具名。
- **本仓库的落地情况在 §8**：pi 的 8 + 3 各自是已实现 / 已覆盖 / 不做，不做的都带一句架构原因。

## 1. pi 的工具清单（核对结果）

### 1.1 内置工具（`packages/coding-agent/src/core/tools/index.ts`）

| 工具 | 参数 | 关键行为 | 源码 | NSH 实现状态 |
|---|---|---|---|---|
| `read` | `path`,`offset?`,`limit?` | 文本与图片（jpg/png/gif/webp/bmp）同一工具；文本截断到 2000 行 / 50KB；图片作为附件下发 | `tools/read.ts` | 已覆盖 `src/tools/read.ts`（行号 + offset/limit；图片因 NSH 无附件面无对等实现） |
| `bash` | `command`,`timeout?`（秒） | 单次 `spawn` 执行，输出截断后**存临时文件**并给出路径；非零退出码以 `Command exited with code N` 的 **isError 结果**回给模型（codemode 脚本里仍拿到结构化值） | `tools/bash.ts` | 已覆盖 `src/tools/bash.ts`（一次性 `/bin/bash -lc` + 超时；截断走 `src/tools/clip.ts`，未见 "存临时文件" 一项） |
| `powershell` | 同 bash | Windows 方言，与 bash 共用实现 | `tools/powershell.ts` | **不做**：仓库跑 Linux，`nsh.json` 只授权 `/bin/bash` 一个可执行文件 |
| `edit` | `path`,`edits[]{oldText,newText}` | **一次多段**精确文本替换，互不重叠；带 `constrainedSampling` | `tools/edit.ts` | **已实现** `src/tools/edit.ts`：`edits[]` 多段 + 保留单段 `old_string`/`new_string`/`replace_all`；字段用 snake_case，兼容 `oldText`/`newText` 别名 |
| `write` | `path`,`content` | 新建或整体覆盖 | `tools/write.ts` | 已覆盖 `src/tools/write.ts` |
| `grep` | `pattern`,`path?`,`glob?`,`ignoreCase?`,`literal?`,`context?`,`limit?` | 调打包的 `rg`；遵守 .gitignore；上限 100 条匹配 / 50KB，单行截到 500 字符 | `tools/grep.ts` | 已覆盖但**参数未对齐** `src/tools/grep.ts`（现为 `pattern`/`path`/`include`，无 `glob`/`ignoreCase`/`literal`/`context`/`limit`；\*.gitignore 未处理；`rg` 有则用，否则自扫树）——差异已申报给集成者 |
| `find` | `pattern`,`path?`,`limit?` | 调打包的 `fd`；glob 语义 `**`/`*`/`?`；上限 1000 条 | `tools/find.ts` | 已覆盖 `src/tools/glob.ts`（自实现 `**`/`*`/`?`，上限 100 条；无 `fd`、不读 .gitignore） |
| `ls` | `path?`,`limit?` | 目录列举，`/` 后缀标目录，含 dotfiles，上限 500 条 | `tools/ls.ts` | **已实现** `src/tools/ls.ts`（取代自造的树状 `list`；单层列举、`/` 后缀、dotfiles、默认 500 条） |

公共设施：`truncate.ts`（`truncateHead/Tail/Line`，2000 行 / 50KB）、`output-accumulator.ts`、
`tool-definition-wrapper.ts`（`ToolDefinition` → `AgentTool`）、`file-mutation-queue.ts`（同文件串行写）、
`path-utils.ts`（`@` 前缀剥离、cwd 解析）。

### 1.2 内置扩展工具（默认关闭）

| 工具 | 何时出现 | 作用 | 源码 | NSH 实现状态 |
|---|---|---|---|---|
| `codemode` | `defaultTools`/`--tools` 显式开，或 MCP server 的 `codemode` exposure | 模型写 JS，在 QuickJS 沙箱里按 `tools.<name>(args)` 调别的工具，可 `Promise.allSettled` 并发、过滤大输出；全局还有 `searchTools`/`describeTool`/`models`/`store` | `docs/codemode.md` | **不做**：NSH 运行时无 `eval`/`Function`/vm 类沙箱入口，只有 QuickJS 外壳自身；`nsh.json` 也只授权 `/bin/bash`，起不了 node/bun 子进程。见 §8.2 |
| `tool_search` | 显式开，或 MCP 的 `deferred` exposure | 对**未声明**的工具做 BM25 检索，把命中的声明到下一轮 | `docs/cli.md#tools` | **不做（纯工具层做不到）**：工具 `run()` 只能回字符串，改不了下一轮的声明；需要循环侧配合，见 §8.2 与 §9 |
| `mcp__<server>__<tool>` | 连接了 MCP server | 每个 server 工具一个名字；exposure 决定 `direct` / `codemode` / `deferred` | `docs/mcp.md` | **不做**：与"构建期写死注册表、无动态加载"直接冲突 |
| `list_mcp_resources` 等 3 个 | MCP 内建资源 | 资源模板/列表/读取 | `docs/mcp.md` | **不做**：同上，MCP 整体不引入 |

### 1.3 不算"工具"但同等重要的模型面

- 系统提示贡献 `promptSnippet` + `promptGuidelines`（每个工具自带），启动横幅列出加载的指令与资源。
- `extensions`：进程内 TS 模块，可注册工具/命令/快捷键/provider/事件/渲染器（`docs/extensions.md`）。
- `skills`：`SKILL.md` 目录，启动只放 name+description，用时再读全文（`docs/skills.md`）。
- `prompt templates`、`themes`、`Pi packages`（npm/git 分发）。
- 斜杠命令：`/model` `/thinking` `/tree` `/fork` `/clone` `/compact` `/resume` `/export` `/share` `/mcp` `/reload` 等。

## 2. 一工具一行的对照表（核心交付物）

"dsh 插件"列是 `packages/` 下的 npm 包名（`@deepseek-ai/dsh-` 前缀省略）；
"dsh 工具名"列是模型实际看到的 `ctx.tools` 注册名。

| # | pi 工具 | dsh 插件 | dsh 工具名 | 差异要点 | NSH 实现状态（只标 pi 行） |
|---|---|---|---|---|---|
| 1 | `read` | `fs/tool-fs` | `read` | dsh 多出 `readLimit`/`readMaxBytes` 配置、分页 footer、流式读取大文件 | 已覆盖 `src/tools/read.ts` |
| 2 | `read`（图片） | `fs/tool-fs` + `attachment/attachment-local` | `read_image` | dsh 拆成独立工具；需 attachment store + 图片模型路由 | 不做：tool result 只有 `string`，NSH 无附件面 |
| 3 | `write` | `fs/tool-fs` | `write` | 一致；dsh 可选 read-before-write 策略 | 已覆盖 `src/tools/write.ts` |
| 4 | `edit` | `fs/tool-fs` | `edit` | pi 是 `edits[]` 多段，dsh 是 `old_string`/`new_string`/`replace_all` 单段 | 已实现 `src/tools/edit.ts`：多段 + 单段并存 |
| 5 | —（pi 无） | `fs/tool-fs` | `apply_patch` | Codex 风格补丁，跨文件增删改移；`applyPatch` 默认跟随 `edit` | |
| 6 | —（pi 无） | `fs/tool-str-replace-editor` | `str_replace_editor` | `view`/`create`/`str_replace`/`insert`，Claude Code 风格替代编辑面 | |
| 7 | `grep` | `fs/tool-fs-search` | `grep` | 都走打包的 ripgrep；dsh 的 `include` 只有一个 glob、不支持否定 | 已覆盖 `src/tools/grep.ts`，参数未对齐（申报） |
| 8 | `find` | `fs/tool-fs-search` | `glob` | 语义等价，名字不同；dsh 上限 100 条并按顶层条目采样 | 已覆盖 `src/tools/glob.ts`（自实现，无 `fd`） |
| 9 | `ls` | **无直接对应** | — | 最接近的是 `fs/tool-fs-search` 的 `glob` 或 `host` 侧 `ui-sidebar-files`（非模型工具） | 已实现 `src/tools/ls.ts`（取代自造 `list`） |
| 10 | `bash` | `shell/tool-bash` + `shell/bash-local` 或 `shell/bash-sandbox` | `bash` | dsh 有 `workdir`、`run_in_background`、`timeoutMs`、`DSH_*` 环境、`description` 必填、沙箱升级 | 已覆盖 `src/tools/bash.ts`（无后台 job；落盘/报错文案申报） |
| 11 | `powershell` | `shell/tool-pwsh` + `shell/pwsh-local`/`pwsh-sandbox` | `pwsh` | 一致；名字是 `pwsh` | 不做：Linux，只授权 `/bin/bash` |
| 12 | —（pi 无） | `shell/tool-bash-persistent` + `terminal/terminal` + `terminal/terminal-bash` | `bash`（别名，PTY） | 持久会话：cwd/env/子进程跨调用保留；与 #10 互斥装载 | |
| 13 | —（pi 无） | `shell/tool-pwsh-persistent` | `pwsh`（PTY） | Windows 侧持久会话 | |
| 14 | —（pi 无） | `experimental/tool-terminal` + `terminal/terminal` | `terminal_open` `terminal_send` `terminal_read` `terminal_list` `terminal_close` `terminal_signal` | 6 个显式 PTY 工具，可交互、可后台 | |
| 15 | `bash` 的后台能力（pi 靠 `command &`） | `jobs/jobs` + `jobs/jobs-local` + `jobs/tool-jobs` | `job_output` `job_list` `job_kill` | 通用后台 Job：bash/PTY send 都登记；完成通知回注 owning agent | 不做：`job_*` 是 dsh 超集 |
| 16 | `codemode` | `core/tool-registry-ptc` + `ptc-runtime/ptc-runtime` + `ptc-runtime/ptc-runtime-node` | `run_code` | dsh 是 **TypeScript** 程序体、进程内 PTC 运行时；pi 是 QuickJS + JS 脚本 | 不做：打包运行时禁掉 `new Function`/`eval`，见 §8.2 |
| 17 | —（pi 无） | `core/tool-registry-native` | —（注册表根） | 普通工具注册表；与 #16 二选一作为 root | |
| 18 | `tool_search` | **无直接对应** | — | dsh 用 `extensions` 的运行时挂载 + 预设/作用域做工具可见性，没有 BM25 延迟发现 | 不做：纯工具层改不了声明，见 §9 |
| 19 | `mcp__*` | `mcp/mcp-client` + `mcp/mcp-resources`（+ `mcp/mcp-manager` `mcp/mcp-account`） | `list_mcp_resources` `list_mcp_resource_templates` `read_mcp_resource` + 各 server 工具 | dsh 的 server 工具直接进注册表；pi 有 `direct/codemode/deferred` 三档 exposure | 不做：与构建期写死冲突 |
| 20 | —（pi 无） | `web/tool-web` + `web/web` + `web/web-search-deepseek`/`web-deepseek-api`/`web-fetch-http` | `web_search` `web_fetch` | pi 没有联网工具，只有 `!command` 与扩展 | |
| 21 | —（pi 无） | `subagent/tool-subagent` + `subagent/subagent` + spawn/fork/acp/codex/claude-code/dsh-sdk 各 backend | `subagent`、`subagent_fork`（别名，`toolName` 可配） | pi 明确"不含 sub-agents"，靠扩展示例实现 | |
| 22 | —（pi 无） | `subagent/tool-subagent-control` | `list_agents` `send_message` `wait_agent` `interrupt_agent` | agent 树控制 | |
| 23 | —（pi 无） | `team/agent-team` + `team/tool-agent-team` | `team_task_create` `team_task_get` `team_task_list` `team_task_update` | 共享任务板 | |
| 24 | —（pi 无） | `todo/tool-todo` | `todo_write` | 会话级待办；UI 渲染清单 | |
| 25 | —（pi 无） | `plan/plan-mode` | `exit_plan_mode` | `/plan` 进入计划模式，评审后退出 | |
| 26 | —（pi 无） | `goal/goal` + `tool-goal` + `goal-round-driver` + `command-goal` | `create_goal` `get_goal` `update_goal` | 跨轮目标持久化 | |
| 27 | —（pi 无） | `schedule/tool-schedule` + `schedule/schedule` | `schedule_create` `schedule_edit` `schedule_list` `schedule_view` | RFC 5545 周期任务 | |
| 28 | `skills`（读 SKILL.md） | `skill/skill` + `skill/skill-filesystem` + `skill/tool-skill` | `skill` | 一致；dsh 另有 `skill-office`、`upstream-skills` | 不在工具面范围（是提示词/资源面，不属于内置 8 + 3） |
| 29 | `extensions` | `extensions`（运行时自改：挂/卸载插件）+ `boot/plugin-manager` + `preset/agent-preset-registry` | `plugin_manager` `cordis_inspect` `plugin_market` | dsh 把扩展做成**运行时可写的 cordis 树**，pi 是启动时加载 TS 模块 | 不做：本仓库无插件系统 |
| 30 | —（pi 无） | `interaction/tool-ask-user` + `interaction/user-questions` | `ask_user_question` | 模型主动问人 | |
| 31 | —（pi 无） | `interaction/user-approval` + `interaction/permission-presets` | —（管线策略） | `tools/pre-execute` 里的一次性批准 | |
| 32 | —（pi 无） | `deliverables/tool-present` | `present` | 声明最终交付文件 | |
| 33 | —（pi 无） | `document/tool-document` | `document_convert` `document_recalculate` `document_render` | Office 文档工具（需 Office skill） | |
| 34 | —（pi 无） | `lsp/tool-lsp` + `lsp/lsp-stdio` | `lsp` | 定义/引用/实现/hover | |
| 35 | —（pi 无） | `session-query/tool-session-list` | `list_session` `list_workspace` | 会话/工作区枚举 | |
| 36 | —（pi 无） | `session-query/tool-session-query`（实验） | `session_search` `session_trace` `session_event_read` `session_event_search` `session_event_trace` | 全文检索历史会话 | |
| 37 | —（pi 无） | `session/tool-session-control` | `session_send_message` | 给别的会话发消息 | |
| 38 | —（pi 无） | `web/tool-cordis`…（见 §3） | — | 见 §3 工具包全表 | |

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

## 7. 附：本仓库 `nsh-agent` 的工具位置（2026-12-03 对齐后）

| 本仓库工具 | 对应 pi | 落点 | 差距 |
|---|---|---|---|
| `bash`（一次性 `spawn`） | `bash` | `src/tools/bash.ts` | 输出不落临时文件；非零退出码仍是正常结果（`exit code: N` 首行），不是 isError |
| `read`（行号+offset/limit） | `read` | `src/tools/read.ts` | 图片读取无附件面；裁剪是行数 + 单行宽度，不是 50KB 字节预算 |
| `write` | `write` | `src/tools/write.ts` | 一致 |
| `edit` | `edit` | `src/tools/edit.ts` | `edits[]` 已对齐；无 pi 的 diff/patch 详情、无 BOM/CRLF 归一 |
| `ls`（单层列举） | `ls` | `src/tools/ls.ts` | 已对齐：`/` 后缀、dotfiles、默认 500 条 |
| `grep` | `grep` | `src/tools/grep.ts` | 参数仍是 `include`；无 `glob`/`ignoreCase`/`literal`/`context`/`limit`；不读 .gitignore |
| `glob` | `find` | `src/tools/glob.ts` | 自己走树，上限 100（pi 是 1000），无 `fd`、不读 .gitignore |
| —— | `powershell` | —— | 不做：Linux + 只授权 `/bin/bash` |
| —— | `codemode` | —— | 不做：无 JS 沙箱入口（见 §8.2） |
| —— | `tool_search` | —— | 不做：纯工具层改不了声明（见 §8.2） |
| —— | `mcp_*` | —— | 不做：与"构建期写死、无动态加载"冲突 |

公共设施：`src/tools/clip.ts` 是 pi `truncate.ts` 的等价物（2000 行 / 50KB，
head 与 tail、单行裁剪、截断提示），目前 `ls` 在用；`read`/`bash`/`grep` 的对齐落在
它们自己的文件里（第 1 组在改，本组未动），差异已申报给集成者。

## 8. NSH 实现状态（2026-12-03）

范围：**只做 pi 有的**。pi 工具面 = 内置 8 个 + 内置扩展 3 个；dsh 的超集不实现。

### 8.1 pi 内置 8 个

| pi 工具 | 结论 | 落点 / 原因 |
|---|---|---|
| `read` | 已覆盖 | `src/tools/read.ts`；图片不做（NSH 无附件面，见 §8.3） |
| `bash` | 已覆盖 | `src/tools/bash.ts`；截断 helper 已就位（`clip.ts`），落盘/报错文案差异申报给集成者 |
| `powershell` | **不做** | 本仓库只跑 Linux，`nsh.json` 的 `process.execute` 只授权 `/bin/bash` |
| `edit` | **已实现** | `src/tools/edit.ts`：`edits[]` 一次多段、互不重叠、基于原文匹配；单段用法保留 |
| `write` | 已覆盖 | `src/tools/write.ts` |
| `grep` | 已覆盖，参数未对齐 | `src/tools/grep.ts` 归第 1 组，差异申报 |
| `find` | 已覆盖 | 即 `src/tools/glob.ts`，不新增重复工具 |
| `ls` | **已实现** | `src/tools/ls.ts` 取代自造 `list`：单层、`/` 后缀、dotfiles、上限 500 |

测试：`tests/ls.test.ts`、`tests/edit.test.ts`、`tests/clip_helper.test.ts`。

### 8.2 pi 内置扩展 3 个

| pi 工具 | 结论 | 原因 |
|---|---|---|
| `tool_search` | **不做**（纯工具层不可行） | 工具 `run()` 只回字符串，改不了下一轮的声明；而且本仓库本来就把全部工具一次声明完，"未声明工具"这个前提不存在。证据钉在 `tests/tool_search_probe.test.ts`（7 例）：一轮三次请求拿到的是**同一个 `ToolSpec[]` 对象**（`seen[0] === seen[1] === seen[2]`）；往模块级 `tools` push 后 `specs()` 立刻可见，但本轮快照不增长；检索到的每个名字都早已在 `specs()` 里。要真做，需要循环侧配合（见 §9） |
| `codemode` | **不做** | 打包/headless 运行时（`nsh test`、`nsh build` 产物）在编译期摘掉了字符串求值：`new Function` → `TypeError: the Function constructor is disabled: nsh runs no code from strings (development builds allow it)`，`eval` → `ReferenceError: eval is not defined`（二进制 prelude 里有 `delete globalThis.eval`）。只有开发宿主（`nsh run`、`nsh test --target tui`）还留着，靠它做工具等于"只在开发时能用"。类型面也没有 vm/`compile` 声明。想绕道起子进程：headless 下 `process.spawn` 直接 `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`；桌面宿主里 `spawn("node")` 被 `capabilities.process.execute` 拒（只授权 `/bin/bash`），只能 `bash -lc "node -e …"`——那就成了又一个 bash 包装，且把模型给的代码交给宿主 node，不是沙箱 |
| `mcp__*`（+ 3 个资源工具） | **不做** | 动态连接外部 server、运行时注册工具，与"构建期写死注册表、无动态加载"直接冲突 |

### 8.3 明确不做的相邻项

- **图片读取**（pi 的 `read` 图片分支）：`model.ts` 的 tool result 只有 `string`，
  没有附件/多模态通道，NSH 侧也没有 attachment 面。
- **`file-mutation-queue`**（同文件串行写）：`write`/`edit` 都是"读→改→写"三步，
  第 2 组做完工具并发后**同一轮里两个写可能交错**。本组没有加锁（NSH 无文件锁，
  进程内队列要放在 `agent.ts` 的调用处，归第 2 组），列为集成注意点。

## 9. 待申报：`tool_search` 若真要做，循环侧需要什么

纯工具层做不到，最小形状如下（本组不改 `agent.ts`）：

1. `Tool.run` 的返回值从 `string` 放宽为一个可辨识联合，例如
   `{ text: string; declare?: string[] }`；工具失败仍是 `Error:` 字符串结果。
2. `agent.ts` 的循环维护"本轮已声明集合"，每轮请求前用
   `specs(declared)` 装配，而不是像现在这样一次 `specs()` 用到轮末。
3. `tool_search` 的实现需要能读注册表（`src/tools/index.ts` 已有）与"已声明集合"
   （只能由循环注入，例如放进 `ToolContext`）。

在此之前，`specs()` 的全量声明已经让"发现"没有意义，因此**不做**是正确结论，
不是妥协。
