# 计划

这个目录记的是 **还没做的事**，按优先级排。每一项自己带着现状、改法、验收标准，
做完就把文件顶部的状态改成 `done` 并在下面补一行结果，不删文件。

当前基线（2026-12-03 采样）：

- 源码 2035 行（含测试），`nsh test` 35 个用例全绿。
- 工具集固定 7 个：`bash` `read` `write` `edit` `ls` `grep` `glob`。
- 架构不再动：没有插件、没有 JSON-RPC、没有动态加载。计划里的每一项都必须符合这个前提。

## 优先级

| # | 事项 | 为什么排这里 | 规模 | 状态 |
|---|---|---|---|---|
| [01](./01-abort-bash.md) | `Ctrl+O` 中断不住正在跑的 bash | 文档承诺了但实际不成立，用户一按就发现 | ~20 行 + 1 测试 | done |
| [02](./02-read-clip.md) | `read` / `grep` 的输出能打爆上下文 | 一行十万字符就足以让下一次请求超限 | ~30 行 + 2 测试 | done |
| [03](./03-parallel-tools.md) | 同一轮的多个 tool call 串行执行 | 纯速度收益，模型越爱并发越亏 | ~25 行 + 1 测试 | done |
| [04](./04-retry.md) | 一次 429 / 5xx / 断流就整轮报废 | 请求级失败，重试不改变循环语义 | ~25 行 + 2 测试 | done |
| [05](./05-ux.md) | 会话只能载入最近一个、中途不落盘、没有用量 | 体验项，可以随时插队 | 分散 | done |

## 调研产物（不是待办）

- [06-pi-vs-dsh-tool-map.md](./06-pi-vs-dsh-tool-map.md) — pi coding-agent 的工具清单逐项对照到
  deepseek-harness 的 cordis 插件包；含 sdk-minimal 实际装载了哪些行、以及仍然对不上的三处缺口。
  2026-12-03 起还带着"NSH 实现状态"（§8）：pi 的 8 + 3 个工具在本仓库各自是已实现 / 已覆盖 /
  不做（附架构原因），以及 `tool_search` 真要做时循环侧需要的最小改动（§9）。
- [07-dsh-package-index.md](./07-dsh-package-index.md) — deepseek-harness `packages/` 的按组包索引，
  用来给"要补什么"找落点。

## 约定

- 先 `nsh test` 全绿，再 `nsh check` 类型检查，两项都过才算完成。
- 不加新的源文件层级；需要新文件就在 `src/` 下平铺一个，并在 README 的结构表里补一行。
- 每一项都要求「不改变循环语义」：工具失败仍是 `Error:` 结果，不中断循环。
- 需要真模型的只有 `tests/e2e.test.tsx`，单独跑：`nsh test --target tui tests/e2e.test.tsx`。
