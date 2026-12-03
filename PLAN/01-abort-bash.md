# 01 · Ctrl+O 中断不住正在跑的 bash

**状态：done**｜优先级 高｜规模 ~20 行 + 1 测试

结果（2026-12-03）：`ToolContext.signal` 已加入 types.ts，`Exec` 签名第 4 参为 `signal?`；
`processExec` 在 abort 时 `child.kill()`（已 aborted 立即 kill），exit 后移除 listener；
`bash.ts` 传 `ctx.signal`，`agent.ts` 的 `runTool` ctx 带 `signal: combined`。
kill 后 `code === null`，bash 报 `exit code: signal`，循环在下一检查点以 `aborted` 结束。
测试 `tests/abort.test.ts` 2 例（exec 层 + Agent 级，均 <1s 返回），`nsh test` 全绿、`nsh check` 通过。

## 现状

`Ctrl+O` 路由到 `src/ui/App.tsx` 的 `interrupt()` → `Agent.abort()`（`src/agent.ts:120`），
它只 abort 了 `this.controller`。这个 signal 只做两件事：

1. 传给 `chat()` → `fetch(..., { signal })`，能在等模型时断掉；
2. 在 `runLoop`（`src/agent.ts:78`）每执行一个 tool call **之前**检查 `signal.aborted`。

问题在 `src/tools/exec.ts`：`processExec` 里 `process.spawn` 出来的 child 既没被保存、
也没人监听 signal，所以一个 `npm install` / `sleep 300` 跑起来以后，按 `Ctrl+O`
什么都不会发生，只能等 `config.commandTimeoutMs`（默认 300000ms）到点。
`ToolContext`（`src/tools/types.ts`）里也没有 signal 可传。

## 改法

1. `ToolContext` 加 `signal?: AbortSignal`。
2. `Exec` 签名加一个 signal 参数，或在 `processExec` 里由调用方传 ctx。
   推荐把 `Exec` 改成 `(command, cwd, timeoutMs, signal?) => Promise<ExecResult>`。
3. `processExec`：`signal?.addEventListener("abort", () => child.kill())`，
   并在 exit 后 `removeEventListener`（长会话里 listener 只增不减也是泄漏）。
4. `bash.ts` 传 `ctx.signal`；`src/agent.ts:142` 的 `runTool` 调用处把 `signal` 放进 ctx。
5. `kill()` 之后结果里已经会带 `signal`（见 `exec.ts` 的 `result.error` 分支；
   nsh 的 `ChildProcess` 有 `kill()`，`process.d.ts:107`），确认报错文案能读出来。

## 验收

- `tests/loop.test.ts` 或 `tests/tools.test.ts` 加一例：注入一个会 sleep 5s 的 exec，
  100ms 后 abort，断言在 1s 内返回且循环给出 `aborted`。
- 手动：`nsh run --target tui`，让它跑 `sleep 300`，按 `Ctrl+O`，界面应在 1s 内回「已中断」。
