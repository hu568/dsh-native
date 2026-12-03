# 03 · 同一轮的多个 tool call 串行执行

**状态：done**｜优先级 中｜规模 ~25 行 + 1 测试

## 现状

`src/agent.ts:77` 起：

```ts
for (const call of result.toolCalls) { ... await opts.runTool(name, args) ... }
```

模型一次发 3 个独立的 `read` / `grep` 就要等 3 个完整往返。OpenAI 形状的协议里这些调用
互不依赖，并发是安全的。

## 改法

```ts
const settled = await Promise.all(result.toolCalls.map(async (call) => { ... }));
for (const item of settled) { messages.push(toolMessage(item)); onEvent(tool_end); }
```

要点：

- **回填顺序必须保持** `toolCalls` 原序（虽然客户端按 `tool_call_id` 配对，但顺序乱了
  对某些兼容 gateway 是雷）。
- 每个 call 仍各自 `try/catch`，一个失败不能连坐其它 —— 现在的语义要保住。
- `signal.aborted` 的检查从「每个 call 前」改成「每个 call 内部/结果收集时」；
  注意 abort 时未完成的 Promise 不能把异常抛出循环（`Promise.all` 会 reject 整组，
  用 `Promise.allSettled` 或让每个任务自己吞掉异常）。
- `tool_start` 事件可以在 map 之前统一发，UI 的 phase 切换不受影响。

## 验收

- 现有 `tests/loop.test.ts` 的「several calls in one turn each get their own result」
  继续过（它断言了 `["read","bash"]` 的顺序和各自 `tool_call_id`）。
- 加一例：两个各 sleep 200ms 的假工具，整轮耗时 < 400ms（证明真的并发）。

## 结果

`runLoop` 用 `Promise.all` 并发执行同一轮的 tool call，结果按原序回填并各自 `try/catch`；
abort 后不再发起新 call，未完成的 call 只留下 `Error: aborted` 结果。新增并发计时测试。
