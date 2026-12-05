# 会话与路径

## 会话存储

一个会话 = 一个 JSON 文件。

```ts
interface SessionRecord {
  id: string;            // crypto.randomUUID()
  title: string;         // 第一条用户消息的第一行，最多 60 字符
  createdAt: number;
  updatedAt: number;
  messages: Message[];   // 不含 system
}
```

```ts
interface SessionStore {
  readonly dir: string;                       // 内存存储是 ""
  save(session: SessionRecord): Promise<void>;
  load(id: string): Promise<SessionRecord | null>;
  list(): Promise<SessionSummary[]>;
  latest(): Promise<SessionRecord | null>;
}
```

两个实现：

| 实现 | 何时用 | 语义 |
|---|---|---|
| `createFileStore(dir)` | `dir` 非空 | 一个 `<id>.json` 一个会话 |
| `createMemoryStore()` | `dir` 为空 | 进程内 `Map`，重启即丢 |

门面还导出 `createSessionStore(dir?)`、`store()`、`save` / `load` / `list` / `latest`
这几个便捷函数，它们跟着当前配置的目录走。

```mermaid
flowchart TD
    A["store()"] --> B["defaultDir()"]
    B --> C["config.sessionDir"]
    C -->|非空| F["createFileStore(dir)"]
    C -->|空| D["process.dataDir"]
    D -->|非空| F2["createFileStore(<data>/assistant/sessions)"]
    D -->|空| E["paths.sessionDir()"]
    E -->|非空| F3["createFileStore(<app>/.sessions)"]
    E -->|空| M["createMemoryStore()"]
    F --> SAVED["缓存：目录变了才换 store"]
    F2 --> SAVED
    F3 --> SAVED
    M --> SAVED
```

### 写入是整文件 + rename

```ts
await fs.writeFile(tmp, JSON.stringify(session, null, 2));
await fs.rename(tmp, target);     // 失败且目标存在时：先 unlink 再 rename
```

```mermaid
sequenceDiagram
    participant U as save()
    participant FS as 文件系统
    U->>FS: mkdir(dir, recursive)
    U->>FS: writeFile(<id>.json.tmp)
    U->>FS: rename(tmp → <id>.json)
    alt rename 抛错
        U->>FS: exists(<id>.json)?
        alt 目标存在
            U->>FS: unlink(<id>.json)
            U->>FS: rename(tmp → <id>.json) 再试一次
        else 目标不存在
            U-->>U: 抛出原始错误
        end
    end
```

nsh 没有文件锁，也没有 append 保证，所以**不追加、不增量写**。
写入不是崩溃安全的原子事务——这是一条已知边界，不是 bug。

### 读取是校验过的

`toRecord` 会逐字段检查：`id` / `title` 是字符串，时间戳是数字，`messages` 是数组，
每条消息有字符串 `role` 和 `content`。任何一条不符就抛 `TypeError`，
而不是把坏数据交给模型。

`list()` 会跳过 `.json.tmp` 残留文件；坏的 `<id>.json` 会让 `list()` 抛错
（这是刻意的：宁可让宿主看见损坏，也不要悄悄吞掉一个会话）。

### id 就是文件名

`/^[A-Za-z0-9_-]{1,128}$/`，不符合直接抛 `invalid session id`。
这条校验是路径穿越的唯一防线，别绕过它。

### 标题

`titleFor(messages)`：第一条 `user` 消息里第一个非空行，超过 60 字符截断加 `…`；
一条用户消息都没有就是 `"新会话"`。

### 界面层的保存节奏

`ui/App.tsx` 自己决定什么时候存：

```mermaid
sequenceDiagram
    participant A as Agent
    participant UI as ui/App.tsx
    participant S as session.ts
    A-->>UI: tool_end
    UI->>UI: persistSoon()（≥2000ms 才真的存）
    UI->>S: save(record)
    A-->>UI: done
    UI->>S: persist()（进轮必存一次）
```

- **每个工具结果之后**尝试保存，但最多每 `2000ms` 一次（`PERSIST_EVERY_MS`），
  免得拖慢流式输出。
- **一轮结束时**必定保存一次。
- 保存失败只写状态栏（`会话保存失败：…`），不影响对话。

## 路径推导

三个函数，三条链，都在 `src/paths.ts`。

```mermaid
flowchart TD
    subgraph W["workdir()"]
        W1["DSH_WORKDIR"] -->|空| W2["dirname(process.dataDir)"]
        W2 -->|空| W3["appRoot()"]
        W3 -->|空| W4["/"]
    end
    subgraph S["sessionDir()"]
        S1["DSH_SESSION_DIR"] -->|空| S2["<dataDir>/assistant/sessions"]
        S2 -->|空| S3["<appRoot>/.sessions"]
        S3 -->|空| S4["''（只存内存）"]
    end
```

`dataDirectory()` 就是 `process.dataDir`，没有就是 `""`。测试或「被宿主收走了
process 权限」的宿主可以用 `setDataRoot(dir)` 固定，传 `null` 恢复。

`nsh test`（`process.dataDir` 为 `null`）与 web 目标都没有数据根，
所以那里的会话落在 `<appRoot>/.sessions`——这就是为什么仓库里有一个 `.sessions/`
（已被 `.gitignore` 忽略）。

`appRoot()` 从 `import.meta.url` 推：`file:` 与 `asset:` 两种 URL 都会先解码成原生路径。
打包产物如果没有自己的目录（合成根解析成 `/`），`appRoot()` 返回 `""`——
`/` 不是任何人的应用目录。`modulePath(url)` 单独暴露，因为 web 目标的 `asset://`
前缀和桌面端的 `file://` 不一样。

## 复制进宿主之后会发生什么

```mermaid
flowchart LR
    subgraph R["本仓库"]
        R1["workdir() = 应用目录"]
        R2["sessionDir() = <app>/.sessions"]
    end
    subgraph H["复制进桌面宿主"]
        H1["workdir() = dirname(dataDir)"]
        H2["sessionDir() = <dataDir>/assistant/sessions"]
    end
    R1 -->|process.dataDir 出现| H1
    R2 -->|process.dataDir 出现| H2
```

1. `process.dataDir` 存在（桌面应用都有），于是 `workdir()` 变成数据根的上一级，
   `sessionDir()` 变成 `<数据根>/assistant/sessions`。
2. **源码树里不再出现 `.sessions/`**，除非宿主显式设了 `DSH_SESSION_DIR`。
3. **已有的 `.sessions/` 不会自动迁移。** 迁移与否是宿主的决定。
   要搬就自己把 `<appRoot>/.sessions/*.json` 拷到新目录，文件格式一样。

`tests/paths.test.ts` 的 `saves under <data root>/assistant/sessions, not in the app's tree`
就是钉这条行为的。
