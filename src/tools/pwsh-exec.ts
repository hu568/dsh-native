/**
 * PowerShell 执行器：跑哪个 PowerShell、命令外面包什么、结局怎么归类。
 *
 * 和 exec.ts 分开放，是因为 bash 与 PowerShell 是两种语言：没有中间的 shell
 * 引号层，命令字符串作为单个 argv 元素交给 -Command，由 PowerShell 自己解析。
 *
 * "哪个 pwsh" 在 Windows 上是运行时问题，不是静态问题：机器上可能装着
 * PowerShell 7、只有 Microsoft Store 的别名，或只有 Windows PowerShell 5.1。
 * Store 别名能通过文件存在性探测，但 CreateProcess 起不来（os error 1920），
 * 所以这里不做存在性探测——候选顺序是环境变量的纯函数，谁能真正启动谁留下。
 */

import { isAbsolute } from "path";
import process from "process";
import { mergedEnvironment } from "../config";
import type { PwshExec, PwshResult } from "./types";

/** 每次调用都带上的开关：不读 profile、不要 logo、不交互，命令之间不残留状态。 */
const PWSH_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"];

/**
 * 面向模型的环境覆盖。上游在 spawn 的 env 里给这些值，而 nsh 的 spawn 不接受
 * env，所以改成在 PowerShell 会话里赋值：效果对命令自己启动的子进程一致。
 * 没有 TERM=dumb——那是 POSIX 概念，pwsh 不读它。
 */
export const ENV_OVERRIDES: Record<string, string> = {
  NO_COLOR: "1",
  PAGER: "cat",
  GIT_PAGER: "cat",
};

/**
 * UTF-8 输出固定，永远在最前面。子进程按 UTF-8 解码字节，而 Windows
 * PowerShell 5.1 默认写控制台/OEM 代码页，非 ASCII 输出会乱码；pwsh 7 默认
 * UTF-8，不受影响。用 `; ` 串在第 1 行，PowerShell 报错的行号才不会偏移——
 * 也正因如此，每条命令只拼一次（同一个会话里重复设置没有必要）。
 */
export const ENCODING_PREAMBLE =
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";

/** 环境变量的值，名字大小写不敏感：nsh 给的叫 "Path"，Node 给的叫 "PATH"。 */
export function envOf(env: Record<string, string>, name: string): string {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return "";
}

/** 环境覆盖拼成的 PowerShell 赋值语句。 */
export function envPreamble(overrides: Record<string, string> = ENV_OVERRIDES): string {
  return Object.entries(overrides)
    .map(([name, value]) => "$env:" + name + "='" + value.replace(/'/g, "''") + "'; ")
    .join("");
}

/**
 * 交给 `-Command` 的那一段文本：UTF-8 + 环境 preamble，然后是命令本身。
 * 已带 preamble 的文本不再拼第二遍。
 */
export function pwshCommand(command: string, overrides: Record<string, string> = ENV_OVERRIDES): string {
  if (command.startsWith(ENCODING_PREAMBLE)) return command;
  return ENCODING_PREAMBLE + envPreamble(overrides) + command;
}

/** 是否为 Windows（Node 说 "win32"，nsh 按 Rust 的习惯说 "windows"）。 */
function isWindows(platform: string): boolean {
  return platform === "win32" || platform === "windows";
}

/**
 * 候选可执行文件，按尝试顺序。显式配置给定时它就是全部——那是一句信任声明；
 * 否则 Windows 上是：PowerShell 7 安装 → PATH 里各目录的 pwsh.exe（Microsoft
 * Store 装法、用户自己加的位置都在这里）→ Windows PowerShell 5.1 兜底。
 * PATH 条目可能带 setx 留下的引号，要剥掉。
 */
export function candidatePwshPaths(
  env: Record<string, string>,
  configured = "",
  platform: string = process.platform,
): string[] {
  if (configured.length > 0) return [configured];
  if (!isWindows(platform)) return ["pwsh"];
  const programFiles = envOf(env, "ProgramFiles");
  const systemRoot = envOf(env, "SystemRoot");
  const candidates: string[] = [];
  const add = (candidate: string): void => {
    // nsh 的 PATH 是主机 PATH 的两段拼接，同一目录会重复出现好几次；去重后
    // 失败信息才读得下去，重试的候选也不会有重复的。
    if (!candidates.includes(candidate)) candidates.push(candidate);
  };
  add((programFiles.length > 0 ? programFiles : "C:\\Program Files") + "\\PowerShell\\7\\pwsh.exe");
  for (const entry of envOf(env, "PATH").split(";")) {
    const trimmed = entry.trim().replace(/^"|"$/g, "");
    if (trimmed.length === 0) continue;
    add(trimmed.replace(/[\\/]+$/, "") + "\\pwsh.exe");
  }
  add(
    (systemRoot.length > 0 ? systemRoot : "C:\\Windows") +
      "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  // A manifest that must also work on POSIX cannot grant the absolute Windows
  // paths above (nsh rejects the whole list on Linux when one entry is not
  // absolute there). Bare names are valid on both, so they stay as the last
  // resort: nsh resolves them through the host's PATH, where PowerShell 7 and
  // 5.1 installers put them.
  add("pwsh.exe");
  add("powershell.exe");
  return candidates;
}

/** 一条命令的完整 argv（argv[0] 是可执行文件）。 */
export function pwshArgv(executable: string, command: string): string[] {
  return [executable, ...PWSH_ARGS, pwshCommand(command)];
}

/** spawn 结算时报告的东西。 */
export interface PwshExit {
  code?: number | null;
  signal?: string | null;
  /** 运行时提前结束它的原因（超时、行过长）；自己正常退出时为空。 */
  error?: string | null;
  /** 上面那个原因的 code（ETIMEDOUT 等）。 */
  errorCode?: string | null;
}

/** 本执行器用到的那个子进程形状（nsh 的 ChildProcess 只认这三个事件）。 */
export interface PwshChild {
  on(event: "stdout" | "stderr", handler: (text: string) => void): void;
  on(event: "exit", handler: (result: PwshExit) => void): void;
  kill(): void;
}

/** 启动一个候选；真实实现是 process.spawn，测试里是替身。 */
export type PwshSpawn = (
  executable: string,
  args: string[],
  options: { cwd: string; timeoutMs: number | null },
) => PwshChild;

/** 一次收集的全部原始事实。 */
interface Collected {
  stdout: string;
  stderr: string;
  exit: PwshExit;
  killedByUs: boolean;
}

/**
 * 收齐输出并等退出。中止走 kill，并用 killedByUs 记住"这一下是我们打的"——
 * Windows 把强杀报成退出码 1、无信号，光看退出码分不出"命令失败"和"我们停的"。
 */
function collect(child: PwshChild, signal?: AbortSignal): Promise<Collected> {
  let stdout = "";
  let stderr = "";
  let killedByUs = false;
  return new Promise<Collected>((resolve) => {
    child.on("stdout", (text) => {
      stdout += text;
    });
    child.on("stderr", (text) => {
      stderr += text;
    });
    child.on("exit", (exit) => {
      signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, stderr, exit, killedByUs });
    });
    const onAbort = (): void => {
      killedByUs = true;
      child.kill();
    };
    signal?.addEventListener("abort", onAbort);
    // 监听器装好之后再补一次：已经中止的调用不该白跑一条命令。
    if (signal?.aborted) onAbort();
  });
}

/** 这个候选是不是压根没启动起来（而不是命令自己失败）。 */
function launchFailed(collected: Collected): boolean {
  const { exit, stdout, stderr } = collected;
  if (exit.error === undefined || exit.error === null || exit.error.length === 0) return false;
  if (exit.errorCode === "ETIMEDOUT") return false;
  // 有输出说明命令跑过，失败是命令的失败；一点输出都没有才算启动失败。
  return stdout.length === 0 && stderr.length === 0;
}

/** 把一次收集投影成工具面看到的结果。 */
function settle(collected: Collected, executable: string): PwshResult {
  const { exit } = collected;
  const timedOut = exit.errorCode === "ETIMEDOUT";
  let stderr = collected.stderr;
  if (!timedOut && exit.error !== undefined && exit.error !== null && exit.error.length > 0) {
    const code = exit.errorCode === undefined || exit.errorCode === null ? "" : " " + exit.errorCode;
    stderr += "[exec error" + code + "] " + exit.error + "\n";
  }
  return {
    stdout: collected.stdout,
    stderr,
    code: exit.code === undefined ? null : exit.code,
    timedOut,
    aborted: collected.killedByUs && !timedOut,
    executable,
  };
}

/** 一句话说明一个候选为什么被跳过。 */
function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * 造一个执行器。`spawn` 与 `env` 都是参数：解析顺序和"谁能启动"的判定可以
 * 在没有 PowerShell 的机器上测。第一次启动成功的候选被记住，与 exec.ts 同思路。
 */
export function createPwshExec(
  spawn: PwshSpawn,
  env: () => Record<string, string> = mergedEnvironment,
  platform: string = process.platform,
): PwshExec {
  const windows = isWindows(platform);
  let chosen = "";
  return async (command, cwd, timeoutMs, signal) => {
    // nsh 只接受绝对路径；相对路径在它那里会报成"没有权限"，与这里的候选
    // 顺延混在一起就没人看得懂了。按目标平台判断，测试才能在 POSIX 上
    // 钉住 Windows 的 "C:\..." 路径。
    // nsh 的 "path" 不导出 win32，所以 Windows 的绝对路径由盘符/UNC 前缀判断。
    const absolute = windows
      ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(cwd)
      : isAbsolute(cwd);
    if (!absolute) throw new Error("pwsh: cwd must be absolute, got: " + cwd);
    if (signal?.aborted) {
      return { stdout: "", stderr: "", code: null, timedOut: false, aborted: true, executable: "" };
    }
    const skipped: string[] = [];
    // 记住的那个先试；它要是不见了（PowerShell 被卸载、Store 包被换掉），
    // 这一条命令不能就此永久失败：清掉缓存，退回完整候选表重来一遍。
    for (const candidate of chosen.length > 0
      ? [chosen, ...candidatePwshPaths(env(), "", platform)]
      : candidatePwshPaths(env(), "", platform)) {
      if (skipped.some((entry) => entry.startsWith(candidate + ": "))) continue;
      const argv = pwshArgv(candidate, command);
      let child: PwshChild;
      try {
        child = spawn(argv[0], argv.slice(1), { cwd, timeoutMs: timeoutMs > 0 ? timeoutMs : null });
      } catch (err) {
        // 起不来的候选（没有安装、Store 别名 os error 1920）不是命令失败：交给下一个。
        skipped.push(candidate + ": " + message(err));
        continue;
      }
      const collected = await collect(child, signal);
      if (launchFailed(collected)) {
        skipped.push(candidate + ": " + message(collected.exit.error));
        continue;
      }
      chosen = candidate;
      return settle(collected, candidate);
    }
    // 候选可能上百个（PATH 里每个目录一个），原样拼进错误信息没人看得下去：
    // 同一句原因只留一次，并给出跳过与失败的个数。
    throw new Error("no PowerShell this app may run: " + summarizeSkipped(skipped));
  };
}

/** `path: reason` 已经收集好的跳过记录，按原因去重后再报。 */
function summarizeSkipped(skipped: string[]): string {
  if (skipped.length === 0) return "no candidate executable";
  const reasons = new Map<string, number>();
  for (const entry of skipped) {
    const at = entry.indexOf(": ");
    const reason = at < 0 ? entry : entry.slice(at + 2);
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [reason, count] of reasons) parts.push(reason + " (" + count + " candidate(s))");
  return skipped.length + " candidate(s) refused: " + parts.join("; ");
}

/** 真实实现：nsh 的 process.spawn，一个命令一棵进程树。 */
export const processPwsh: PwshExec = createPwshExec((executable, args, options) =>
  process.spawn(executable, args, options) as unknown as PwshChild,
);

export default processPwsh;
