/**
 * Where the app lives: 应用目录 / 工作目录 / 会话目录的推导链（宿主数据根优先）。
 *
 * 三条链的终点都必须是一个**真实可用的目录**。Windows 上这条界线比 POSIX 更容易
 * 踩：盘根 `"D:\"` 与盘符相对根 `"D:"` 看起来像路径，却不是哪个应用的目录，也不是
 * 谁能随便往里写的目录。所以这里把「解析到根」一律当成「没有自己的目录」，交回
 * 给下一级回落，而不是把一个假的目录交给会话层。
 */

import { dirname, isAbsolute, join, resolve } from "path";
import process from "process";
import { config } from "./config";

/** `import.meta.url` 还原成本机原生路径：`file:` 与 `asset:` 先解码，路径原样返回。 */
export function modulePath(url: string): string {
  const bare = url.replace(/^file:\/\//, "").replace(/^asset:\/?\/?/, "/");
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

/** 盘根：`"D:\"`、`"D:/"`、`"D:"` 都算。它们不是任何人的应用目录。 */
export function isDriveRoot(path: string): boolean {
  return /^[A-Za-z]:[\\/]?$/.test(path);
}

/**
 * 一个模块路径所属的应用目录；`""` 表示这个构建没有自己的目录。
 *
 * 三种形态会到达这里。打包后的模块保留 URL 的形态（去掉 scheme 后是
 * "/D:/app/App.tsx"），而 nsh 交给源码模块的是裸 Windows 路径
 * （例如 "d:/app/src/x.ts"）。两种都在去掉 URL 的前导斜杠之后成为 "D:/..."；
 * 不去掉的话，`resolve()` 会把 "/D:" 读成一个根加一个盘符，落到 "D:\D:\..."。
 *
 * 第三种是 Windows 上真正踩过的那一个：模块就在应用目录**里面**时（`App.tsx` 在根、
 * `src/paths.ts` 在根下），nsh 给出的是根相对路径 "/src/paths.ts"。`dirname` 是
 * "/src"，而 `resolve("/src", "..")` 在 Windows 上得到 "D:" —— 盘符相对根，
 * 不等于 "/"，于是 `"root !== '/'"` 这道守卫会把它当应用目录返回，会话目录随后变成
 * "D:\.sessions" 并被权限拒绝。根与盘根都不是应用目录，一律交回 ""。
 */
export function appRoot(): string {
  return appRootOf(import.meta.url);
}

/**
 * 上面那条推导的纯函数版本（同一个逻辑，只是模块 URL 由调用方给）。
 *
 * 拆出来是为了能测：真正的 `import.meta.url` 由构建决定，测试没法把它换成
 * 「根相对形态」再跑一遍；而这条路径在 Windows 上出过错，必须有一条能钉住它的用例。
 */
export function appRootOf(moduleUrl: string): string {
  try {
    const raw = modulePath(moduleUrl);
    // URL 形态的盘符路径会多一个前导 "/"（"/D:/app/App.tsx"）；裸 Windows 路径
    // （"D:/app/src/x.ts"）没有。去掉它之后两者都是 "D:/..."。
    const here = /^\/[A-Za-z]:[\\/]/.test(raw) ? raw.slice(1) : raw;
    if (!here.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(here)) return "";
    const drive = /^[A-Za-z]:[\\/]/.test(here);
    // POSIX 上 "D:/app" 不是绝对路径，resolve() 会把它接到当前目录后面；盘符
    // 路径本来就是一个完整的 Windows 路径，先补一个根再解析，最后去掉补上的
    // 那一个 "/"，结果在哪个平台上都是 "D:/..." 的形状。
    const absolute = drive && !isAbsolute(here) ? "/" + here : here;
    let root = resolve(dirname(absolute), "..");
    if (drive && absolute !== here && root.startsWith("/")) root = root.slice(1);
    // "" 是一个解析不出目录的相对模块；"/" 是 POSIX 根；"D:" / "D:\" 是盘根。
    // 三种都不是「这个应用自己的目录」。
    if (root === "" || root === "/" || isDriveRoot(root)) return "";
    return root;
  } catch {
    // 没有 URL 的构建：没有应用目录可言。
  }
  return "";
}

/** 一个测试（或收走了 process 的宿主）固定的数据根；null 表示去问 process。 */
let pinnedDataRoot: string | null = null;

/** 固定宿主数据根；传 null 恢复读取 process.dataDir。 */
export function setDataRoot(dir: string | null): void {
  pinnedDataRoot = dir;
}

/** 宿主的数据根，没有就是 ""（web 目标、nsh test）。 */
export function dataDirectory(): string {
  if (pinnedDataRoot !== null) return pinnedDataRoot.trim();
  try {
    const dir = process.dataDir;
    return typeof dir === "string" ? dir.trim() : "";
  } catch {
    return "";
  }
}

/**
 * 当前用户的家目录，没有就是 ""。
 *
 * 读环境而不是 `os.homedir()`：后者要宿主的 `capabilities.homeDir`，没授权时 nsh 直接抛；
 * 而 `USERPROFILE` / `HOME` 是宿主已经授予的普通变量，读它没有额外权限，也正是
 * `tools/exec` 交给子进程的那几个名字之一。
 */
export function homeDirectory(): string {
  try {
    const env = process.env as Record<string, string>;
    return (env["USERPROFILE"] ?? env["HOME"] ?? "").trim();
  } catch {
    return "";
  }
}

/**
 * 工具工作目录的兜底：配置 → 宿主数据根的上一级 → 应用目录 → 当前用户家目录 → ""。
 *
 * 为什么最后一级是 `""` 而不是 POSIX 的 "/"：Windows 上 "/" 解析成当前盘的根，
 * 那是管理员都未必能写的目录，交给工具等于把每条命令都变成权限错误。`""` 让调用方
 * （工具层）落回自己的进程目录，而进程目录一定是可用的。POSIX 上顺序不变。
 */
export function workdir(): string {
  const configured = config.workdir.trim();
  if (configured.length > 0) return configured;
  const data = dataDirectory();
  if (data.length > 0) {
    const parent = dirname(data);
    // 数据根就在盘根下（`"D:\.dsh"`）时，上一级是盘根：不是可用兜底，继续往下走。
    if (parent.length > 0 && !isDriveRoot(parent) && parent !== "/") return parent;
  }
  const app = appRoot();
  if (app.length > 0) return app;
  return homeDirectory();
}

/**
 * 会话目录：配置的（`DSH_SESSION_DIR`）→ `<数据根>/assistant/sessions` →
 * `<应用>/.sessions` → `""`（只存内存）。从不猜别人家的目录。
 *
 * 用 `path.join` 而不是手工拼 "/"：这里的产物是真实文件系统路径，平台分隔符才是
 * 对的那个；内存 fs 里的名字差异由 `fs.cleanPath` 折分隔符统一，不在这里兼容。
 */
export function sessionDir(): string {
  const configured = config.sessionDir.trim();
  if (configured.length > 0) return configured;
  const data = dataDirectory();
  if (data.length > 0) return join(data, "assistant", "sessions");
  const app = appRoot();
  return app.length > 0 ? join(app, ".sessions") : "";
}
