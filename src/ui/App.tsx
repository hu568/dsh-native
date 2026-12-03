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
import { config, loadEnvFile } from "../config";
import type { AgentEvent, Message } from "../model";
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
  let agent: Agent | null = null;
  let controller: AbortController | null = null;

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
      agent = new Agent(config.systemPrompt, workdir());
      const saved = current();
      if (saved !== null) {
        // Resume: the agent's history picks up where the saved one stopped.
        agent.messages.length = 1;
        for (const message of saved.messages) agent.messages.push(message);
      }
    }
    return agent;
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
    };
    current.set(record);
    try {
      await session.save(record);
    } catch (err) {
      status.set("会话保存失败：" + describe(err));
    }
  };

  /** Reads `.env` from the app's directory or one above it, until there is a key. */
  const loadKey = async (): Promise<void> => {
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
    draft.set("");
    phase.set("request");
    status.set("请求中…");
    append(makeEntry("user", text));
    const running = (controller = new AbortController());
    try {
      await loadKey();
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
              status.set("请求中…");
              break;
            case "done":
              if (event.reason === "error") append(makeEntry("error", event.message ?? "请求失败"));
              else if (event.reason === "aborted") append(makeEntry("note", "已中断"));
              else if (event.reason === "max_steps") append(makeEntry("note", "已达到步数上限"));
              status.set("");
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
        entries.set(record.messages.map((message) => toEntry(message)));
        status.set("已载入 " + record.title);
      })
      .catch((err) => status.set("载入失败：" + describe(err)));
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

  effect(() => {
    // The length changes on every token: follow the stream down.
    entries().length;
    if (scroll !== undefined) scroll.scrollToEnd({ animated: false });
  });

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6, borderBottomWidth: 1, borderColor: colors.border }}>
        <Text style={{ color: colors.foreground, fontSize: fontSizes.title, fontWeight: "600" }}>nsh-agent</Text>
        <Text style={{ color: colors.muted, fontSize: fontSizes.small }}>{config.model}</Text>
        <Text testID="session" style={{ color: colors.muted, fontSize: fontSizes.small }}>{"#" + sessionLabel()}</Text>
        <Text testID="workdir" style={{ color: colors.muted, fontSize: fontSizes.small }}>{baseName(workdir())}</Text>
        <View style={{ flex: 1 }} />
        <Text testID="phase" style={{ color: busy() ? colors.accent : colors.muted, fontSize: fontSizes.small }}>
          {phase() === "idle" ? "空闲" : phase() === "request" ? "请求中" : "工具执行中"}
        </Text>
      </View>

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
          {status().length > 0 ? status() : "Enter 发送 · Ctrl+O 中断 · Ctrl+N 新会话 · Ctrl+L 载入最近"}
        </Text>
      </View>
    </View>
  );
}

/** A directory's own name, for the header. */
function baseName(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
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
