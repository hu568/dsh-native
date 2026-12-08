/**
 * The one screen: the conversation, what the agent is doing, and the line the
 * user types into. Everything it shows comes from `AgentEvent`s.
 *
 * Reactivity: a child is handed the *accessor* of its row, never a value read
 * out of one. Reading `item()` here would freeze the row at whatever it held
 * when it was first made, which shows up as a reply that stops after one token.
 */

import { computed, effect, keymap, signal } from "nsh";
import type { ScrollRef } from "nsh";
import { Input } from "nsh/base";
import { Scroll, Text, View } from "nsh";
import { dirname } from "path";
import { Agent } from "../agent";
import { workdir } from "../paths";
import { skillCatalogLine } from "../skills";
import { config, loadEnvFile } from "../config";
import { loadSecrets } from "../secrets-file";
import type { AgentEvent, Message } from "../model";
import { loadProviders, resolveProvider } from "../providers";
import * as session from "../session";
import { firstLine, parseMarkdown } from "./markdown";
import type { Block } from "./markdown";
import { colors, fontSizes } from "./theme";

/** One line of the transcript. */
interface Entry {
  id: number;
  kind: "user" | "assistant" | "tool" | "error" | "note";
  text: string;
  /** The tool's name, for a tool entry. */
  name?: string;
  /** A tool result failed. */
  isError?: boolean;
  /** A tool entry is its result, not its call. */
  result?: boolean;
  /** The call it belongs to. */
  callId?: string;
  /** A tool result shows its lines. */
  expanded?: boolean;
}

/** What the app is doing now. */
type Phase = "idle" | "request" | "tool";

const SHOWN = 200;
/** At most one mid-turn save per this many milliseconds. */
const PERSIST_EVERY_MS = 2000;

let nextId = 1;
function makeEntry(kind: Entry["kind"], text: string, extra: Partial<Entry> = {}): Entry {
  return { id: nextId++, kind, text, ...extra };
}

export function Root() {
  const entries = signal<Entry[]>([]);
  const draft = signal("");
  const phase = signal<Phase>("idle");
  const status = signal("");
  const busy = (): boolean => phase() !== "idle";
  let scroll: ScrollRef | undefined;
  const current = signal<session.SessionRecord | null>(null);
  const picker = signal<session.SessionSummary[] | null>(null);
  const tokens = signal(0);
  let agent: Agent | null = null;
  let controller: AbortController | null = null;
  let lastPersistAt = 0;
  /** The skill catalog text, refreshed before each turn. */
  let skills = "";
  /** The provider + base URL + model last used; null before the first turn. */
  let lastEndpoint: string | null = null;
  /** Where the last resolved key came from; shown in the status line after a turn. */
  let keySource: string = "";
  /** Warnings already in the transcript, so a cached document does not repeat them. */
  const notesSaid = new Set<string>();

  const append = (value: Entry): void => {
    entries.update((list) => [...list, value]);
  };

  /** Appends to the streaming answer instead of starting a line per token. */
  const appendText = (text: string): void => {
    entries.update((list) => {
      const last = list[list.length - 1];
      if (last === undefined || last.kind !== "assistant") return [...list, makeEntry("assistant", text)];
      return [...list.slice(0, -1), { ...last, text: last.text + text }];
    });
  };

  const ensureAgent = (): Agent => {
    if (agent === null) {
      // The skill catalog is discovered once per conversation and put in front
      // of the model by `systemFor`, so it is fresh without a rebuild and the
      // tool can load one by name without the host naming it again.
      agent = new Agent(config.systemPrompt, workdir(), {
        systemFor: () => (skills.length === 0 ? config.systemPrompt : config.systemPrompt + "\n\n" + skills),
      });
      const saved = current();
      // Resume: the agent's history picks up where the saved one stopped. A new
      // conversation starts on a fresh agent, so `reset()` is the only way back.
      if (saved !== null) agent.resume(saved.messages, saved.usage);
    }
    return agent;
  };

  /**
   * Reads provider.json before every turn. A different provider, base URL or
   * model than the last turn had forces a new conversation: an old history
   * carries the previous model's tool-call shapes, which is not a thing to keep
   * feeding a different endpoint. The reset lives here, in the UI layer,
   * because that is the layer that knows a switch happened — the loop is not
   * touched.
   */
  const syncEndpoint = async (): Promise<void> => {
    await loadProviders();
    const provider = await resolveProvider();
    const fingerprint = provider.name + "|" + provider.baseUrl + "|" + provider.model;
    const label = provider.name.length > 0 ? provider.name + " · " + provider.model : provider.model;
    keySource = provider.apiKeySource;
    if (lastEndpoint !== null && lastEndpoint !== fingerprint) {
      if (agent !== null) agent.reset();
      current.set(null);
      entries.set([]);
      tokens.set(0);
      picker.set(null);
      append(makeEntry("note", "模型已切换为 " + label + "，已新开会话"));
      status.set("已切换模型，新会话");
    }
    lastEndpoint = fingerprint;
  };

  const persist = async (): Promise<void> => {
    if (agent === null) return;
    const existing = current();
    const now = Date.now();
    const record: session.SessionRecord = {
      id: existing?.id ?? session.newSessionId(),
      title: existing?.title ?? session.titleFor(agent.messages),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      messages: agent.messages.filter((message) => message.role !== "system"),
      usage: agent.usage,
    };
    current.set(record);
    lastPersistAt = now;
    try {
      await session.save(record);
    } catch (err) {
      status.set("会话保存失败：" + describe(err));
    }
  };

  /** Saves while the turn runs, without slowing the stream; at most every few seconds. */
  const persistSoon = (): void => {
    const now = Date.now();
    if (now - lastPersistAt < PERSIST_EVERY_MS) return;
    lastPersistAt = now;
    void persist();
  };

  /**
   * Makes sure a turn has a key to send.
   *
   * The private credentials file is read here, before every turn: that
   * per-turn read is what turns a rotated key into one that takes effect on
   * the next request, with no restart. Its warnings (never values) are said
   * once in the transcript. `.env` stays the fallback it always was — first
   * in the app's directory, then one above it.
   */
  const loadKey = async (): Promise<void> => {
    // A credentials file that cannot be parsed is not "no credentials": the
    // turn would otherwise fall back to the environment and authenticate as
    // somebody else. `loadSecrets` throws with the path, and the turn reports
    // it; nothing is swallowed here.
    const document = await loadSecrets();
    // Warnings never carry a value (a loose mode, a foreign top-level key), so
    // they are safe to put in the transcript where they stay readable. Each
    // one is said once per session: the document is cached, so the same
    // warning would otherwise be repeated on every turn.
    for (const warning of document.warnings) {
      if (notesSaid.has(warning)) continue;
      notesSaid.add(warning);
      append(makeEntry("note", "凭据文件：" + warning));
    }
    if (config.apiKey.length > 0) return;
    for (const dir of [workdir(), dirname(workdir())]) {
      try {
        await loadEnvFile(dir);
      } catch {
        // No readable .env there: try the next directory.
      }
      if (config.apiKey.length > 0) return;
    }
  };

  const send = async (submitted?: string): Promise<void> => {
    const text = (submitted ?? draft()).trim();
    if (text.length === 0 || busy()) return;
    picker.set(null);
    draft.set("");
    phase.set("request");
    status.set("请求中…");
    append(makeEntry("user", text));
    const running = (controller = new AbortController());
    try {
      await loadKey();
      await syncEndpoint();
      try {
        skills = await skillCatalogLine({ workdir: workdir() });
      } catch {
        // A skill directory that cannot be read means no catalog, not a failed turn.
        skills = "";
      }
      const currentAgent = ensureAgent();
      await currentAgent.run(
        text,
        (event: AgentEvent) => {
          switch (event.type) {
            case "text":
              appendText(event.text);
              break;
            case "tool_start":
              phase.set("tool");
              append(makeEntry("tool", firstLine(event.args, 60), { name: event.name, callId: event.id }));
              status.set("执行工具 " + event.name + "…");
              break;
            case "tool_end":
              phase.set("request");
              append(
                makeEntry("tool", event.text, {
                  name: event.name,
                  callId: event.id,
                  result: true,
                  isError: event.isError,
                }),
              );
              // The turn may still run a while: keep what it already produced.
              persistSoon();
              status.set("请求中…");
              break;
            case "done":
              if (event.reason === "error") append(makeEntry("error", event.message ?? "请求失败"));
              else if (event.reason === "aborted") append(makeEntry("note", "已中断"));
              else if (event.reason === "max_steps") append(makeEntry("note", "已达到步数上限"));
              status.set(keySource.length > 0 ? "密钥来源：" + keySourceLabel(keySource) : "");
              break;
            default:
              break;
          }
        },
        running.signal,
      );
      await persist();
    } catch (err) {
      append(makeEntry("error", describe(err)));
      status.set("");
    } finally {
      phase.set("idle");
      if (agent !== null) tokens.set(agent.totalTokens);
      if (controller === running) controller = null;
    }
  };

  const interrupt = (): void => {
    if (!busy()) return;
    controller?.abort();
    status.set("正在中断…");
  };

  const startNew = (): void => {
    if (busy()) return;
    agent = null;
    current.set(null);
    entries.set([]);
    tokens.set(0);
    picker.set(null);
    status.set("新会话");
  };

  const loadLatest = (): void => {
    if (busy()) return;
    session
      .latest()
      .then((record) => {
        if (record === null) {
          status.set("还没有已保存的会话");
          return;
        }
        current.set(record);
        agent = null;
        tokens.set(tokenTotal(record.usage));
        entries.set(record.messages.map((message) => toEntry(message)));
        status.set("已载入 " + record.title);
      })
      .catch((err) => status.set("载入失败：" + describe(err)));
  };

  /** Opens the session list, newest first; it replaces the transcript while open. */
  const togglePicker = (): void => {
    if (busy()) return;
    if (picker() !== null) {
      picker.set(null);
      return;
    }
    session
      .list()
      .then((summaries) => {
        picker.set(summaries);
        status.set(summaries.length === 0 ? "还没有已保存的会话" : "选择一个会话");
      })
      .catch((err) => status.set("读取会话列表失败：" + describe(err)));
  };

  /** Loads the chosen session and closes the picker. */
  const chooseSession = (id: string): void => {
    if (busy()) return;
    session
      .load(id)
      .then((record) => {
        if (record === null) {
          status.set("会话已不存在");
          return;
        }
        current.set(record);
        agent = null;
        entries.set(record.messages.map((message) => toEntry(message)));
        tokens.set(tokenTotal(record.usage));
        picker.set(null);
        status.set("已载入 " + record.title);
      })
      .catch((err) => status.set("载入失败：" + describe(err)));
  };

  const closePicker = (): void => {
    if (picker() !== null) picker.set(null);
  };

  const visible = computed(() => {
    const list = entries();
    return list.length > SHOWN ? list.slice(list.length - SHOWN) : list;
  });

  const sessionLabel = computed(() => {
    const record = current();
    return record === null ? "未保存" : record.id.slice(0, 8);
  });

  /** A tool result opens and closes. */
  const toggle = (id: number): void => {
    entries.update((list) => list.map((item) => (item.id === id ? { ...item, expanded: item.expanded !== true } : item)));
  };

  // The app's own keys: "always" keeps them alive while the input has the focus.
  keymap.bind("ctrl+o", interrupt, { when: "always", overFocused: true });
  keymap.bind("ctrl+n", startNew, { when: "always", overFocused: true });
  keymap.bind("ctrl+l", loadLatest, { when: "always", overFocused: true });
  keymap.bind("ctrl+p", togglePicker, { when: "always", overFocused: true });
  keymap.bind("escape", closePicker, { when: "always", overFocused: true });

  effect(() => {
    // The length changes on every token: follow the stream down.
    entries().length;
    if (scroll !== undefined) scroll.scrollToEnd({ animated: false });
  });

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6, borderBottomWidth: 1, borderColor: colors.border }}>
        <Text style={{ color: colors.foreground, fontSize: fontSizes.title, fontWeight: "600" }}>dsh-native</Text>
        <Text style={{ color: colors.muted, fontSize: fontSizes.small }}>{config.model}</Text>
        <Text testID="session" style={{ color: colors.muted, fontSize: fontSizes.small }}>{"#" + sessionLabel()}</Text>
        {/* Only this cell gives up room: a Windows user name is wider than
            "dsh-native", and without shrinking the working directory the row
            overflows and the phase (the last cell) is laid out past the edge —
            the app then reads as if it had no phase at all. */}
        <Text testID="workdir" style={{ flexShrink: 1, color: colors.muted, fontSize: fontSizes.small }}>
          {baseName(workdir())}
        </Text>
        <View style={{ flex: 1 }} />
        <Text testID="usage" style={{ color: colors.muted, fontSize: fontSizes.small }}>{formatTokens(tokens()) + " tok"}</Text>
        <Text testID="phase" style={{ color: busy() ? colors.accent : colors.muted, fontSize: fontSizes.small }}>
          {phase() === "idle" ? "空闲" : phase() === "request" ? "请求中" : "工具执行中"}
        </Text>
      </View>

      <If when={picker() !== null}>
        <View testID="session-picker" style={{ borderBottomWidth: 1, borderColor: colors.border, paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8, gap: 4 }}>
          <Text style={{ color: colors.muted, fontSize: fontSizes.small }}>{"选择会话（Ctrl+P 或 Esc 关闭）"}</Text>
          <Each of={picker() ?? []} key={(item) => item.id}>
            {(item) => (
              <View
                testID={"session-" + item().id}
                role="button"
                focusable
                onPress={() => chooseSession(item().id)}
                style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 6, paddingRight: 6, paddingTop: 4, paddingBottom: 4, borderRadius: 4, backgroundColor: colors.surface }}
              >
                <Text style={{ flex: 1, color: colors.foreground, fontSize: fontSizes.body }}>{item().title}</Text>
                <Text style={{ color: colors.muted, fontSize: fontSizes.small }}>{relativeTime(item().updatedAt)}</Text>
              </View>
            )}
          </Each>
          <If when={(picker()?.length ?? 0) === 0}>
            <Text style={{ color: colors.muted, fontSize: fontSizes.small }}>{"还没有已保存的会话"}</Text>
          </If>
        </View>
      </If>

      <Scroll ref={(node: ScrollRef) => { scroll = node; }} style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 6, flexDirection: "column" }} testID="conversation">
        <If when={entries().length === 0}>
          <Text style={{ color: colors.muted, fontSize: fontSizes.body }}>{"输入问题后按 Enter 发送。"}</Text>
        </If>
        <Each of={visible()} key={(item) => item.id}>
          {(item) => <Line entry={item} onToggle={toggle} />}
        </Each>
      </Scroll>

      <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8, gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingLeft: 8, paddingRight: 8, paddingTop: 4, paddingBottom: 4, backgroundColor: colors.surface }}>
          <Text style={{ color: colors.accent, fontSize: fontSizes.body }}>›</Text>
          <Input
            testID="prompt"
            value={draft()}
            onChange={(event) => draft.set(event.value)}
            onSubmit={(event) => void send(event.text)}
            placeholder={busy() ? "等待回答…" : "说点什么，Enter 发送"}
            submitBehavior="submit"
            autoFocus
            disabled={busy()}
            style={{ flex: 1, color: colors.foreground, fontSize: fontSizes.body, placeholderColor: colors.muted }}
          />
        </View>
        <Text testID="status" style={{ color: status().length > 0 ? colors.accent : colors.muted, fontSize: fontSizes.small }}>
          {status().length > 0 ? status() : "Enter 发送 · Ctrl+O 中断 · Ctrl+N 新会话 · Ctrl+L 载入最近 · Ctrl+P 切换会话"}
        </Text>
      </View>
    </View>
  );
}

/** The key source as a person reads it, never the value. */
function keySourceLabel(source: string): string {
  switch (source) {
    case "ref-stored":
      return "凭据文件";
    case "ref-env":
      return "环境变量";
    case "config":
      return "config";
    case "legacy":
      return "provider.json 明文（建议迁移到 apiKeyEnv）";
    default:
      return "未知";
  }
}

/** The tokens a stored session reported, for the header after a load. */
export function tokenTotal(usage?: { promptTokens: number; completionTokens: number }): number {
  return usage === undefined ? 0 : usage.promptTokens + usage.completionTokens;
}

/** A token count as the header shows it: `12.3k`, `980`. */
export function formatTokens(count: number): string {
  if (count < 1000) return String(Math.max(0, Math.round(count)));
  if (count < 1_000_000) {
    const thousands = count / 1000;
    return (thousands >= 100 ? thousands.toFixed(0) : thousands.toFixed(1)).replace(/\.0$/, "") + "k";
  }
  return (count / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
}

/** When a session was last used, as the picker shows it. */
export function relativeTime(at: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - at);
  if (diff < 60_000) return "刚刚";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return minutes + " 分钟前";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + " 小时前";
  const days = Math.floor(hours / 24);
  if (days < 30) return days + " 天前";
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * A directory's own name, for the header.
 *
 * Both separators count: nsh hands the app a Windows path ("D:\\CODE\\app") on
 * that desktop, and splitting on "/" alone would put the whole path in the
 * header, pushing the token count and the phase off the row.
 */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length === 0 ? path : parts[parts.length - 1];
}

/** The first `count` lines of a text, with a mark when more follow. */
function limitLines(text: string, count: number): string {
  const lines = text.split("\n");
  if (lines.length <= count) return text;
  return lines.slice(0, count).join("\n") + "\n…";
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}

/** A stored message, back on screen. */
function toEntry(message: Message): Entry {
  if (message.role === "tool") {
    return makeEntry("tool", message.content, { result: true, isError: message.content.startsWith("Error:") });
  }
  if (message.role === "assistant") {
    const call = message.tool_calls?.[0];
    const text = call === undefined ? message.content : message.content + (message.content.length > 0 ? "\n" : "") + "⚙ " + call.function.name;
    return makeEntry("assistant", text);
  }
  if (message.role === "user") return makeEntry("user", message.content);
  return makeEntry("note", message.content);
}

/**
 * One transcript line. `entry` is the row's accessor, so a line that is being
 * streamed into keeps updating: reading it here is what ties the view to it.
 */
function Line(props: { entry: () => Entry; onToggle: (id: number) => void }) {
  const kind = (): Entry["kind"] => props.entry().kind;
  return (
    <View style={{ gap: 2 }}>
      <If when={kind() === "user"}>
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Text style={{ color: colors.accent, fontSize: fontSizes.body }}>›</Text>
          <Text style={{ flex: 1, color: colors.foreground, fontSize: fontSizes.body }}>{props.entry().text}</Text>
        </View>
      </If>
      <If when={kind() === "error"}>
        <Text style={{ color: colors.error, fontSize: fontSizes.body }}>{props.entry().text}</Text>
      </If>
      <If when={kind() === "note"}>
        <Text style={{ color: colors.muted, fontSize: fontSizes.small }}>{props.entry().text}</Text>
      </If>
      <If when={kind() === "tool"}>
        <ToolLine entry={props.entry} onToggle={props.onToggle} />
      </If>
      <If when={kind() === "assistant"}>
        <View style={{ gap: 4 }}>
          <Each of={blocksOf(props.entry)} key="index">
            {(block) => <Block block={block} />}
          </Each>
        </View>
      </If>
    </View>
  );
}

/** The Markdown blocks of an entry, recomputed as its text grows. */
function blocksOf(entry: () => Entry): Block[] {
  return parseMarkdown(entry().text);
}

/** A tool call, or its result, which opens and closes. */
function ToolLine(props: { entry: () => Entry; onToggle: (id: number) => void }) {
  const item = (): Entry => props.entry();
  const label = (): string => item().name ?? "tool";
  return (
    <View style={{ gap: 2 }}>
      <If when={item().result !== true}>
        <Text style={{ color: colors.tool, fontSize: fontSizes.small }}>{"⚙ " + label() + " " + item().text}</Text>
      </If>
      <If when={item().result === true}>
        <View
          role="button"
          focusable
          onPress={() => props.onToggle(item().id)}
          style={{ gap: 2, backgroundColor: colors.surface, borderRadius: 4, paddingLeft: 6, paddingRight: 6 }}
        >
          <Text style={{ color: item().isError === true ? colors.error : colors.muted, fontSize: fontSizes.small }}>
            {"  ↳ " + label() + " · " + lineCount(item().text) + " 行" + (item().isError === true ? " · 失败" : "") + (item().expanded === true ? " · 点按收起" : " · 点按展开")}
          </Text>
          <If when={item().expanded === true}>
            <Text style={{ color: colors.muted, fontSize: fontSizes.small }}>{limitLines(item().text, 20)}</Text>
          </If>
        </View>
      </If>
    </View>
  );
}

function lineCount(text: string): number {
  return text.split("\n").length;
}

/** A Markdown block: code keeps its surface, prose keeps its size. */
function Block(props: { block: () => Block }) {
  const block = (): Block => props.block();
  const kind = (): string => block().kind;
  return (
    <View>
      <If when={kind() === "code"}>
        <View style={{ backgroundColor: colors.surface, borderRadius: 4, padding: 6 }}>
          <Text style={{ color: colors.foreground, fontSize: fontSizes.small, fontFamily: "ui-monospace" }}>{block().text}</Text>
        </View>
      </If>
      <If when={kind() === "heading"}>
        <Text style={{ color: colors.foreground, fontSize: fontSizes.title, fontWeight: "600" }}>{block().text}</Text>
      </If>
      <If when={kind() === "bullet"}>
        <Text style={{ color: colors.foreground, fontSize: fontSizes.body }}>{"• " + block().text}</Text>
      </If>
      <If when={kind() === "text"}>
        <Text style={{ color: colors.foreground, fontSize: fontSizes.body }}>{block().text}</Text>
      </If>
    </View>
  );
}
