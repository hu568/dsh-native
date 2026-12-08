/**
 * 跑一条 PowerShell 命令，把退出码和它打印的内容交给模型。
 *
 * 与 bash 的差别只在"哪门语言"和"怎么结束的"：返回形状保持 `exit code: N`
 * 一致，额外的超时/中止标记说明这条命令是被停掉的，而不是自己失败的——
 * Windows 把强杀报成退出码 1 且没有信号，只看数字会让模型以为命令真的失败了。
 */

import { config } from "../config";
import { processPwsh } from "./pwsh-exec";
import { clipLines, optNumber, optString, reqString, resolvePath } from "./types";
import type { PwshResult, Tool, ToolContext } from "./types";

/** 只保留前 `maxOutputLines` 行，在末尾标出被切掉的位置。 */
function clipOutput(text: string): string {
  const clipped = clipLines(text, config.maxLineLength);
  const lines = clipped.split("\n");
  if (lines.length <= config.maxOutputLines) return clipped;
  const kept = lines.slice(0, config.maxOutputLines).join("\n");
  return kept + "\n[truncated: showing " + config.maxOutputLines + " of " + lines.length + " lines]";
}

/**
 * stdout 在前，stderr 带上标记接在后：合并成一段会让模型分不清哪句是命令
 * 的输出、哪句是它的报错。
 */
function body(result: PwshResult): string {
  let text = result.stdout;
  if (result.stderr.length > 0) {
    if (text.length > 0 && !text.endsWith("\n")) text += "\n";
    text += "[stderr]\n" + result.stderr;
  }
  return text.length > 0 ? text : "(no output)";
}

/**
 * 第一行永远是退出码，与 bash 同一个形状，认得它的消费者不用改。
 *
 * Windows 报不出"被信号杀掉"：我们 kill 掉的进程以退出码 1 结束、signal 为
 * null，和命令自己 exit 1 长得一模一样。所以实测事实（timedOut / aborted）
 * 在这里覆盖那个数字——被我们停掉的命令没有自己的退出状态，按 bash 的口径
 * 写 signal；只有命令自己结束时才写它的真实退出码。
 */
function statusLines(result: PwshResult, timeoutMs: number): string[] {
  // 被我们停掉的命令没有自己的退出状态：两种停法都按 bash 的口径写 signal。
  const stopped = result.aborted || result.timedOut;
  const code = result.code === null ? "signal" : String(result.code);
  const lines = ["exit code: " + (stopped ? "signal" : code)];
  if (result.timedOut) lines.push("[timed out after " + timeoutMs + "ms]");
  if (result.aborted) lines.push("[stopped: interrupted before the command exited]");
  return lines;
}

export const pwsh: Tool = {
  name: "pwsh",
  description:
    "Runs a PowerShell command in the workspace and returns its exit code, stdout and stderr. Each call starts a fresh non-interactive PowerShell, so no shell state (variables, location, modules) carries over: pass workdir instead of cd. Use native Windows paths (C:\\...) and $env:NAME for variables. Commands time out after a while; a force-killed command is reported with a timeout or interruption marker, not as a command failure.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "The PowerShell command to run." },
      description: {
        type: "string",
        description: "A few words saying what the command does, for the transcript.",
      },
      timeoutMs: {
        type: "number",
        description: "How long the command may take, in milliseconds; the configured command timeout when omitted.",
      },
      workdir: {
        type: "string",
        description: "Where to run it; the workspace root when omitted. A relative path resolves against the workspace.",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const command = reqString(args, "command");
    // description 只是给人看的转录行文字，本仓库没有单独的工具卡片要填它，
    // 所以它是可选的、也不参与校验：命令字符串才是这条调用的全部输入。
    const timeoutMs = optNumber(args, "timeoutMs", config.commandTimeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error("invalid timeoutMs: expected a positive number, got " + JSON.stringify(args.timeoutMs));
    }
    const cwd = resolvePath(ctx, optString(args, "workdir", ".") || ".");
    const exec = ctx.pwsh ?? processPwsh;
    // 启动失败要抛（由 runLoop 变成一条 Error: 结果）；被中断则不抛——bash 在
    // 同一情形下返回 `exit code: signal`，模型还能看到命令已经打印的部分。
    const result = await exec(command, cwd, timeoutMs, ctx.signal);
    const output = clipOutput(body(result));
    return statusLines(result, timeoutMs).join("\n") + "\n" + output;
  },
};

export default pwsh;
