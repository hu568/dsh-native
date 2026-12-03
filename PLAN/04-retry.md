# 04 · 一次 429 / 5xx / 断流就整轮报废

**状态：done**｜优先级 中｜规模 ~25 行 + 2 测试

## 现状

`src/client.ts:21`：`if (!res.ok) throw new Error(status + text)`，没有重试。
sdk-minimal 里的 `llm-retry` 插件被「失败就是一条错误消息」的哲学省掉了。
但 429 / 5xx / 连接中断是 **请求级** 失败，重试 2 次不改变循环语义，收益却很实在。

## 改法

在 `chat()` 外面包一层：

```ts
for (let attempt = 0; ; attempt += 1) {
  try { return await once(); }
  catch (err) {
    if (attempt >= config.retryLimit || !retryable(err)) throw err;
    await sleepMs(config.retryDelayMs * 2 ** attempt, signal);
  }
}
```

- `retryable`：`429`、`5xx`、网络异常（TypeError: fetch failed）、断流（读到一半 EOF）。
  非 429 的 4xx（401/400/404）**不重试**，那是配置或请求本身错了。
- 需要把 `res.status` 挂到 Error 上（比如 `(err as any).status = res.status`），才能分类。
- 重试也要响应 `signal`：`sleepMs` 用 `AbortSignal` 打断，否则按了 `Ctrl+O` 还要再等一轮退避。
- config 加三项：`retryLimit`（默认 2）、`retryDelayMs`（默认 800）。
- 流式响应一旦已经吐出 token，**不要**重试（会重复输出；不如让循环报错）。

## 验收

- 加测试（用现有 `Transport` 注入点）：第一次 500、第二次 200，断言拿到正常结果且只报一次。
- 加测试：401 不重试，直接抛。
- 现有 `tests/stream.test.tsx` 的桩不受影响。

## 结果

`chat()` 外包指数退避重试（`retryLimit` / `retryDelayMs`），只重试 429、5xx、网络错误与
未收到 `[DONE]` 的断流；已吐出 token 后不再重试。HTTP 错误带 `status`，退避可被
`AbortSignal` 打断。新增 `tests/retry.test.ts` 覆盖 500 重试、401 不重试、已输出不重试。
