// Interim narration (the model's own words between steps, e.g. «Прогоню
// полный набор, чтобы подтвердить 11 passed.») stays visible in the feed as a
// `.md.interim` block: only agent *steps* (thoughts, tools, process cards) fold
// into the summary row, never the model's replies.
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`<div id="msgs" class="msgs"></div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.group.label": "agent steps",
    "web.group.reads_one": "{count} read",
    "web.group.reads_few": "{count} reads",
    "web.group.reads_many": "{count} reads",
    "web.group.commands_one": "{count} command",
    "web.group.commands_few": "{count} commands",
    "web.group.commands_many": "{count} commands",
    "web.group.processes_one": "{count} process",
    "web.group.processes_few": "{count} processes",
    "web.group.processes_many": "{count} processes",
    "web.turn.tools_one": "{count} tool",
    "web.turn.tools": "{count} tools",
    "web.action.show": "show",
    "web.action.hide": "hide",
    "web.msg.copy": "copy",
    "web.msg.copy_md": "copy markdown",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const stream = await import("../src/modules/webui/assets/js/feed/stream.js");
const turn = await import("../src/modules/webui/assets/js/feed/turn.js");
const group = await import("../src/modules/webui/assets/js/feed/activity-group.js");

function mountTab(id: string): HTMLElement {
  const feed = win.document.createElement("div");
  feed.className = "feed";
  win.document.body.appendChild(feed);
  store.tabs.tabs.push({ id, feed });
  return feed as HTMLElement;
}

function row(cls: string): HTMLElement {
  const node = win.document.createElement("div");
  node.className = cls;
  return node as HTMLElement;
}

describe("narration stays visible while steps fold", () => {
  beforeEach(() => {
    store.tabs.tabs = [];
    store.settings.config = {};
    win.document.body.textContent = "";
  });

  it("keeps the reply in the feed when the next tool starts", () => {
    const feed = mountTab("N1");
    stream.onText("Прогоню полный набор.", "N1");
    turn.onToolStart({ sessionId: "N1", toolCallId: "c1", name: "read_file", args: {} });

    const note = feed.querySelector(".md") as HTMLElement;
    const detail = feed.querySelector(".group-detail") as HTMLElement;
    expect(note.classList.contains("interim")).toBe(true);
    expect(detail.contains(note)).toBe(false);
    expect(note.closest(".group-detail")).toBeNull();
    expect(detail.querySelector(".act")).toBeTruthy();
  });

  it("folds a background process card into the step group", () => {
    const feed = mountTab("N2b");
    const think = row("think");
    const read = row("act recon");
    const proc = row("procrow");
    for (const node of [think, read, proc]) feed.appendChild(node);
    group.foldHistory(feed);

    const detail = feed.querySelector(".group-detail") as HTMLElement;
    expect(detail.contains(proc)).toBe(true);
    expect(feed.querySelector(".group-sum .parts")?.textContent).toContain("1 process");
  });

  it("keeps the final answer outside the group with its copy actions", () => {
    const feed = mountTab("N2");
    stream.onText("narration", "N2");
    turn.onToolStart({ sessionId: "N2", toolCallId: "c1", name: "read_file", args: {} });
    stream.onText("final answer", "N2");
    turn.onTurnEnd({ sessionId: "N2", success: true, toolCalls: 1 });

    const answers = Array.from(feed.querySelectorAll(".md")) as HTMLElement[];
    const final = answers[answers.length - 1];
    expect(final.textContent).toContain("final answer");
    expect(final.closest(".group-detail")).toBeNull();
    expect(final.classList.contains("interim")).toBe(false);
    expect(feed.querySelector(".msg-actions")).not.toBeNull();
  });

  it("promotes an answer closed early by a gate status instead of hiding it", () => {
    const feed = mountTab("N3");
    stream.onText("answer", "N3");
    stream.onMeta("checking the result", "N3", "status");
    turn.onTurnEnd({ sessionId: "N3", success: true, toolCalls: 0 });

    const answer = feed.querySelector(".md") as HTMLElement;
    expect(answer.closest(".group-detail")).toBeNull();
    expect(answer.classList.contains("interim")).toBe(false);
  });

  it("history replay leaves replies outside the folded steps", () => {
    const feed = mountTab("N4");
    const note = row("md interim");
    note.textContent = "middle of the turn";
    const act = row("act recon");
    const answer = row("md");
    answer.textContent = "final";
    for (const node of [note, act, answer]) feed.appendChild(node);

    group.foldHistory(feed);
    const detail = feed.querySelector(".group-detail") as HTMLElement;
    expect(detail.contains(note)).toBe(false);
    expect(detail.contains(act)).toBe(true);
    expect(detail.contains(answer)).toBe(false);
    expect(note.isConnected).toBe(true);
  });

  it("quiet live hides flagged narration while keeping the final answer", () => {
    store.settings.config = { ui: { verbosity: "quiet" } };
    const feed = mountTab("Q1");
    stream.onText("промежуточная нарация", "Q1", true);
    expect(feed.querySelector(".md")).toBeNull();

    stream.onText("финальный ответ", "Q1");
    turn.onTurnEnd({ sessionId: "Q1", success: true, toolCalls: 1 });
    const md = feed.querySelector(".md") as HTMLElement;
    expect(md.textContent).toContain("финальный ответ");
    expect(feed.textContent).not.toContain("промежуточная нарация");
  });

  it("normal live keeps flagged narration visible", () => {
    store.settings.config = { ui: { verbosity: "normal" } };
    const feed = mountTab("Q2");
    stream.onText("промежуточная нарация", "Q2", true);
    turn.onToolStart({ sessionId: "Q2", toolCallId: "c1", name: "read_file", args: {} });
    const md = feed.querySelector(".md") as HTMLElement;
    expect(md.textContent).toContain("промежуточная нарация");
  });

  it("quiet history skips interim assistant replies but keeps the final answer", async () => {
    store.settings.config = { ui: { verbosity: "quiet" } };
    const feed = mountTab("Q3");
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "вопрос" },
        { ts: "t2", kind: "assistant", text: "промежуточная нарация" },
        { ts: "t3", kind: "tool_call", toolCallId: "c1", name: "read_file", args: {} },
        { ts: "t4", kind: "assistant", text: "финальный ответ" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const { loadHistory } = await import("../src/modules/webui/assets/js/feed/history.js");
    await loadHistory({ id: "Q3", feed } as never);
    expect(feed.textContent).not.toContain("промежуточная нарация");
    const answers = Array.from(feed.querySelectorAll(".md")) as HTMLElement[];
    expect(answers).toHaveLength(1);
    expect(answers[0].textContent).toContain("финальный ответ");
  });

  it("normal history keeps interim assistant replies as well as the final", async () => {
    store.settings.config = { ui: { verbosity: "normal" } };
    const feed = mountTab("Q4");
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "вопрос" },
        { ts: "t2", kind: "assistant", text: "промежуточная нарация" },
        { ts: "t3", kind: "assistant", text: "финальный ответ" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const { loadHistory } = await import("../src/modules/webui/assets/js/feed/history.js");
    await loadHistory({ id: "Q4", feed } as never);
    expect(feed.textContent).toContain("промежуточная нарация");
    expect(feed.textContent).toContain("финальный ответ");
  });
});
