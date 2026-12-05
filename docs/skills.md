# 技能

## 是什么

一个技能就是一个目录，里面有一个 `SKILL.md`：

```
.agents/skills/
  my-skill/
    SKILL.md
    scripts/
    references/
```

`SKILL.md` 的 frontmatter 给出名字和描述，正文是模型要读的说明：

```markdown
---
name: my-skill
description: 什么时候该用这个技能，一句话说清。
---

正文：步骤、约定、示例。
```

这不是插件。技能是**纯文本说明**，只读、不加载代码、不新增权限。
模型通过 `skill(name)` 工具按名字取正文。

## 发现顺序

```mermaid
flowchart TD
    A["discoverSkills({ workdir, homeDir, fs })"] --> B["cleanPath(workdir)"]
    B --> C["根 1: <workdir>/.agents/skills<br/>source = workdir"]
    C --> D["repoRoot(fs, workdir)<br/>向上找第一个含 .git 的目录"]
    D -->|找到| E["根 2: <repo>/.agents/skills<br/>source = repo"]
    D -->|没有| F["跳过"]
    E --> G["homeDirectory()"]
    F --> G
    G -->|授予| H["根 3: <home>/.agents/skills<br/>source = user"]
    G -->|未授予| I["跳过"]
    H --> J["逐根读目录，按名字去重<br/>近的赢"]
    I --> J
    J --> K["按 name.localeCompare 排序"]
```

最近的一份优先，同名后面的被遮蔽。对应 `SkillSource` 的
`"workdir"` / `"repo"` / `"user"`，另有 `"explicit"` 给 `options.roots` 显式指定的根。

## 容错

设计原则：**少几个技能，不是错误。**

```mermaid
flowchart LR
    A["读一个技能目录"] --> B{"根目录可读?"}
    B -->|否| Z["跳过整个根"]
    B -->|是| C{"目录名以 . 开头?"}
    C -->|是| Z2["跳过该目录"]
    C -->|否| D{"SKILL.md 可读?"}
    D -->|否| Z2
    D -->|是| E{"frontmatter 有 name?"}
    E -->|否| F["退回目录名"]
    E -->|是| G["用 frontmatter 的 name"]
    F --> H["收下这个技能"]
    G --> H
```

| 情况 | 行为 |
|---|---|
| 根目录不存在 / 不可读 | 跳过 |
| 目录名以 `.` 开头 | 跳过 |
| `SKILL.md` 缺失或不可读 | 跳过该技能 |
| frontmatter 缺 `name` | 退回用目录名 |
| frontmatter 缺 `description` | 当作空串 |
| home 未授予（`os.homedir()` 抛 `ERR_ACCESS_DENIED`） | 当成没有 user 级技能 |

## frontmatter 解析

只读两个顶层标量：`name` 和 `description`。**故意不引入 YAML 解析器**：

- 缩进行（`/^\s/`）属于嵌套字段，直接忽略。
- 只认 `^([A-Za-z0-9_-]+)\s*:\s*(.*)$` 这种顶层键。
- 值去引号；无引号的值遇到 `" #"` 就截止（YAML 注释）。
- 没有闭合 `---` 的文件视为**没有 frontmatter**，整篇都是正文。
- `\r\n` 统一成 `\n`。

嵌套 map、列表、`allowed-tools` 这类字段一律忽略——它们不影响这个工具的行为。

## 怎么进入 system

```mermaid
sequenceDiagram
    participant UI as ui/App.tsx
    participant S as skills.ts
    participant A as Agent
    UI->>S: skillCatalogLine({ workdir })
    S-->>UI: catalogText() 每行一个 "- name: description"
    UI->>A: new Agent(system, cwd, { systemFor })
    Note over A: 每次请求前
    A->>UI: systemFor(messages)
    UI-->>A: config.systemPrompt，空行，再加 skills
```

目录文本的形状：

```
Available skills (load one with the skill tool by name):
- my-skill: 什么时候该用这个技能，一句话说清。
- no-desc-skill
```

没有技能时是空串，不会在 system 里留一段空标题。

## 模型侧

`skill(name)` 返回：

```
Skill: my-skill
Directory: /abs/path/.agents/skills/my-skill
Skill file: /abs/path/.agents/skills/my-skill/SKILL.md

<正文>
```

**目录放在最前面是有意的**：正文里的 `scripts/foo.sh`、`references/x.md`
都是相对技能目录的，模型不用猜。

## 给宿主用

```ts
import { discoverSkills, findSkill, catalogText } from "./src/index";

const skills = await discoverSkills({ workdir: "/repo", homeDir: "/home/me" });
const catalog = catalogText(skills);        // 直接拼进 system
const one = await findSkill("my-skill");    // 或 null
```

要自己解析一份 `SKILL.md` 的 frontmatter，用 `parseFrontmatter(text)`——
它在 `src/skills.ts` 里导出，**不在门面上**：门面只给宿主发现与读取技能所需的四个函数。

`SkillOptions` 的四个字段都有默认值，宿主只传它要改的：

| 字段 | 默认 |
|---|---|
| `fs` | `realFs` |
| `workdir` | `workdir()` |
| `homeDir` | `os.homedir()`，没有就跳过 |
| `roots` | 按上面的顺序算出来 |

传 `roots` 就**完全替换**计算出来的根，仍然近的在前——测试就是这么做的。
