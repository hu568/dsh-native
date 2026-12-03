# 02 · read / grep 的输出能打爆上下文

**状态：done**｜优先级 高｜规模 ~30 行 + 2 测试

结果（2026-12-03）：`clipLines` 已上移到 `src/tools/types.ts` 导出，`bash.ts` 改为 import（行为不变）；
`read.ts` 在编号前对每行 `clipLines(..., config.maxLineLength)`，行号格式 ` 1234| ` 未动，
2MB 报错文案补了 `use offset/limit to page through the file`；`grep.ts` 的 `capLines`
先裁每条 match 行再限 100 条。测试 `tests/clip.test.ts` 2 例（50k 单行 read、超长命中行 grep），
`nsh test` 全绿、`nsh check` 通过。

## 现状

`src/tools/bash.ts` 有一对 `clipLines` / `clipOutput`，按 `config.maxLineLength`（默认 2000）
和 `config.maxOutputLines`（默认 400）裁。`read` 和 `grep` 都没有对应的保护：

- `src/tools/read.ts`：有 `MAX_BYTES = 2MB` 的总量闸，但 **没有每行长度上限**，
  默认一次 2000 行（`config.readLimit`）。压缩过的 JS/CSS、单行 JSON、几万字符的日志行，
  会被原样拼进 tool result。
- `src/tools/grep.ts`：`capLines` 只限条数（100 行），每行多少字符不管。

而 `trimHistory`（`src/agent.ts:50`）是按 **条数** 裁（`config.historyLimit`，默认 200 条），
不是按 token。所以一条巨型 tool result 就足以让下一次请求超限，且裁不掉——它太新。

## 改法

1. 把 `clipLines` 从 `bash.ts` 提到 `src/tools/types.ts`，导出 `clipLines(text, maxLineLength)`。
   `bash.ts` 改为 import，行为不变（它现在还会 `clipOutput`，那部分留在 bash）。
2. `read.ts` 在 `lines.splice` 之后、编号之前对每行做 `clipLines`。
3. `grep.ts` 的 `capLines` 里对每条 match 行做同样的裁剪。
4. 顺带：`read` 的 2MB 门限保留，但报错文案要告诉模型「用 offset/limit 分页」。

## 注意

- 裁剪标记统一用 ` [truncated]`（bash 现在就是这个），模型已经认得。
- 别改 `read` 的行号宽度（` 1234| `），测试 `tests/tools.test.ts` 在断言编号格式。

## 验收

- 加测试：写一个 50k 字符单行的临时文件，`read` 返回值长度 < maxLineLength + 少量开销，且带截断标记。
- 加测试：`grep` 命中一条超长行，返回同样被裁。
- 手动：`nsh test` 全绿。
