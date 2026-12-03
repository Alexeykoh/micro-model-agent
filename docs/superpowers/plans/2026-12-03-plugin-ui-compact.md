# Plugin UI Compact Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a turn ends, show only the last plugin UI block after the final text; keep earlier blocks in the DOM behind one show/hide toggle, with identical behavior in history replay.

**Architecture:** A small `ui-block-more.ts` owns the toggle DOM and its label. `ui-block.ts` gains `mountUiBlocks()` — the single mount path used by both live `turn_end` flush and `history.ts` replay. `onUiBlock()` keeps addressing blocks by `data-block-id` inside the hidden container, and promotes the last hidden block when the visible one is removed. No server, SSE, journal or plugin contract changes.

**Tech Stack:** Bun, TypeScript (frontend `tsconfig.frontend.json`), happy-dom DOM tests via `bun test`, Biome, `bun run quality`.

---

## File structure

| File | Responsibility |
| --- | --- |
| `src/modules/webui/assets/js/feed/ui-block-more.ts` (new) | Toggle button + hidden container DOM, label, count, open state |
| `src/modules/webui/assets/js/feed/ui-block.ts` | `mountUiBlocks`, live buffer flush, `onUiBlock` update/remove/remove-primary |
| `src/modules/webui/assets/js/feed/history.ts` | Replay uses `mountUiBlocks` instead of per-block `mountUiBlock` |
| `src/modules/webui/assets/styles.css` | `.ublock-more` / `.ublock-rest` quiet styling |
| `src/i18n/en.json`, `src/i18n/ru.json` | `web.ui.more_blocks*` plural keys |
| `tests/webui-ui-block-final-dom.test.ts` | Live flush, toggle, hidden update, remove-primary, history |
| `tests/webui-ui-block-dom.test.ts` | Keep existing render/ SSE idempotence coverage |
| `docs/plugins.md` | One-line note about the toggle |

---

### Task 1: Toggle helper and i18n/CSS foundation

**Files:**
- Create: `src/modules/webui/assets/js/feed/ui-block-more.ts`
- Modify: `src/i18n/en.json` (near `web.ui.*`, lines ~2479), `src/i18n/ru.json` (near `web.ui.*`, lines ~2452)
- Modify: `src/modules/webui/assets/styles.css` (after `.ublock` rules, ~line 4470)
- Test: `tests/webui-ui-block-final-dom.test.ts` (dictionary setup only)

- [ ] **Step 1: Add the helper module**

```ts
// src/modules/webui/assets/js/feed/ui-block-more.ts
// One dim line that reveals/hides the plugin UI blocks left over from a turn.
// No global state: the open flag lives in aria-expanded on the button.
import { el } from "../dom.js";
import { pluralCount, t } from "../i18n.js";

export interface UiBlockToggle {
  toggle: HTMLButtonElement;
  rest: HTMLElement;
  setCount(count: number): void;
  setOpen(open: boolean): void;
  isOpen(): boolean;
}

/** Updates the counter without changing the current open/closed state. */
export function setUiBlockToggleCount(toggle: HTMLElement, rest: HTMLElement, count: number): void {
  if (count <= 0) {
    toggle.remove();
    rest.remove();
    return;
  }
  toggle.dataset.count = String(count);
  const open = toggle.getAttribute("aria-expanded") === "true";
  toggle.textContent = label(count, open);
}

function label(count: number, open: boolean): string {
  return (
    "↳ " +
    pluralCount("web.ui.more_blocks", count) +
    " · " +
    t(open ? "web.action.hide" : "web.action.show")
  );
}

export function createUiBlockToggle(count: number): UiBlockToggle {
  const toggle = el("button", "ublock-more") as HTMLButtonElement;
  toggle.type = "button";
  toggle.dataset.count = String(count);
  const rest = el("div", "ublock-rest hidden");

  function setOpen(open: boolean): void {
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    rest.classList.toggle("hidden", !open);
    toggle.textContent = label(Number(toggle.dataset.count || 0), open);
  }

  toggle.addEventListener("click", () => setOpen(!(toggle.getAttribute("aria-expanded") === "true")));
  setOpen(false);

  return {
    toggle,
    rest,
    setOpen,
    isOpen: () => toggle.getAttribute("aria-expanded") === "true",
    setCount(next: number) {
      setUiBlockToggleCount(toggle, rest, next);
    },
  };
}
```

- [ ] **Step 2: Add en/ru keys**

In `src/i18n/en.json`, next to `"web.ui.unsupported_block"`:

```json
  "web.ui.more_blocks": "{count} blocks",
  "web.ui.more_blocks_one": "{count} block",
  "web.ui.more_blocks_few": "{count} blocks",
  "web.ui.more_blocks_many": "{count} blocks",
```

In `src/i18n/ru.json`, next to the same key:

```json
  "web.ui.more_blocks": "{count} блоков",
  "web.ui.more_blocks_one": "{count} блок",
  "web.ui.more_blocks_few": "{count} блока",
  "web.ui.more_blocks_many": "{count} блоков",
```

`web.action.show` / `web.action.hide` already exist in both dictionaries.

- [ ] **Step 3: Add CSS after the `.ublock` rules**

```css
.ublock-more {
  display: block;
  border: 0;
  background: none;
  color: var(--dim-b);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  padding: 2px 0;
  margin: 2px 0 4px;
}
.ublock-more:hover { color: var(--fg); }
.ublock-rest.hidden { display: none; }
```

No animation is introduced, so `prefers-reduced-motion` needs no extra rule.

- [ ] **Step 4: Extend the DOM test dictionary**

In `tests/webui-ui-block-final-dom.test.ts`, inside `i18n.I18N.dicts.en`, add after `"web.msg.copy_md"`:

```ts
    "web.ui.more_blocks": "{count} blocks",
    "web.ui.more_blocks_one": "{count} block",
    "web.ui.more_blocks_many": "{count} blocks",
    "web.action.show": "show",
    "web.action.hide": "hide",
```

- [ ] **Step 5: Run tests and typecheck**

Run: `bun test tests/webui-ui-block-final-dom.test.ts tests/i18n.test.ts && bun run typecheck:frontend`
Expected: existing tests pass, plural keys are symmetric.

- [ ] **Step 6: Commit**

```bash
git add src/modules/webui/assets/js/feed/ui-block-more.ts src/i18n/en.json src/i18n/ru.json src/modules/webui/assets/styles.css tests/webui-ui-block-final-dom.test.ts
git commit -m "feat(webui): add plugin block toggle helper and i18n"
```

---

### Task 2: `mountUiBlocks` and live flush

**Files:**
- Modify: `src/modules/webui/assets/js/feed/ui-block.ts` (imports ~line 9, `flushPendingUiBlocks` ~line 201)
- Test: `tests/webui-ui-block-final-dom.test.ts`

- [ ] **Step 1: Write the failing tests**

Append inside `describe("ui_block final answer", ...)` in `tests/webui-ui-block-final-dom.test.ts`:

```ts
  it("shows only the last block of a turn and keeps the rest behind one toggle", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    stream.onText("Final", "A");
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });

    const visible = feed.querySelectorAll(".ublock");
    expect(visible).toHaveLength(2); // one shown + one in the hidden container
    expect(visible[0].textContent).toBe("two");
    const toggle = feed.querySelector("button.ublock-more") as HTMLButtonElement;
    expect(toggle.textContent).toContain("1 block");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const rest = feed.querySelector(".ublock-rest") as HTMLElement;
    expect(rest.classList.contains("hidden")).toBe(true);
    expect(rest.querySelector(".ublock")?.textContent).toBe("one");
  });

  it("reveals and hides the remaining blocks with one toggle", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });

    const toggle = feed.querySelector("button.ublock-more") as HTMLButtonElement;
    const rest = feed.querySelector(".ublock-rest") as HTMLElement;
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(rest.classList.contains("hidden")).toBe(false);
    expect(toggle.textContent).toContain("hide");

    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(rest.classList.contains("hidden")).toBe(true);
    expect(toggle.textContent).toContain("show");
  });
```

- [ ] **Step 2: Verify the tests fail**

Run: `bun test tests/webui-ui-block-final-dom.test.ts -t "shows only the last block"`
Expected: FAIL — `button.ublock-more` is null (no toggle yet).

- [ ] **Step 3: Implement `mountUiBlocks` and use it in the flush**

In `ui-block.ts`, change `interface UiBlock {` to `export interface UiBlock {` so history can use the type.

Add the import in `ui-block.ts` after line 9:

```ts
import { createUiBlockToggle } from "./ui-block-more.js";
```

Replace `flushPendingUiBlocks` with:

```ts
/**
 * One visible block per turn: the last one by emit order. Earlier blocks stay
 * in the DOM inside a hidden container and are revealed by one toggle.
 */
export function mountUiBlocks(
  feed: HTMLElement,
  blocks: UiBlock[],
  after?: HTMLElement | null,
): void {
  if (!blocks.length) return;
  const primary = mountUiBlock(feed, blocks[blocks.length - 1], after);
  const earlier = blocks.slice(0, -1);
  if (!earlier.length) return;
  const group = createUiBlockToggle(earlier.length);
  insertAfter(primary, group.toggle);
  insertAfter(group.toggle, group.rest);
  for (const block of earlier) group.rest.appendChild(renderUiBlock(block));
}

/** Drain отложенных блоков хода: сразу после финального текста, до actions. */
export function flushPendingUiBlocks(feed?: HTMLElement | null, after?: HTMLElement | null): void {
  if (!feed) return;
  const buf = pending.get(feed);
  if (!buf || !buf.size) return;
  pending.delete(feed);
  mountUiBlocks(feed, [...buf.values()], after);
}
```

- [ ] **Step 4: Run the tests**

Run: `bun test tests/webui-ui-block-final-dom.test.ts`
Expected: all tests pass, including the two new ones.

- [ ] **Step 5: Commit**

```bash
git add src/modules/webui/assets/js/feed/ui-block.ts tests/webui-ui-block-final-dom.test.ts
git commit -m "feat(webui): show one plugin block per turn with a toggle"
```

---

### Task 3: Hidden-block updates and removal of the visible block

**Files:**
- Modify: `src/modules/webui/assets/js/feed/ui-block.ts` (`onUiBlock`, ~line 213)
- Test: `tests/webui-ui-block-final-dom.test.ts`

- [ ] **Step 1: Write the failing tests**

Append inside the same describe block:

```ts
  it("updates a hidden block in place without duplicating it", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });

    ui.onUiBlock({ sessionId: "A", op: "update", blockId: "u1", deferred: true, block: blk("u1", "updated") });
    const blocks = feed.querySelectorAll(".ublock");
    expect(blocks).toHaveLength(2);
    expect((feed.querySelector(".ublock-rest") as HTMLElement).textContent).toBe("updated");
  });

  it("promotes the last hidden block when the visible one is removed", () => {
    const feed = mountTab("A");
    store.tabs.activeTabId = "A";
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u1", deferred: true, block: blk("u1", "one") });
    ui.onUiBlock({ sessionId: "A", op: "add", blockId: "u2", deferred: true, block: blk("u2", "two") });
    turn.onTurnEnd({ sessionId: "A" });
    ui.onUiBlock({ sessionId: "A", op: "remove", blockId: "u2", deferred: true });

    const toggle = feed.querySelector("button.ublock-more") as HTMLButtonElement | null;
    expect(toggle).toBeNull();
    expect(feed.querySelector(".ublock-rest")).toBeNull();
    expect((feed.querySelector(".ublock") as HTMLElement).textContent).toBe("one");
  });
```

- [ ] **Step 2: Verify they fail**

Run: `bun test tests/webui-ui-block-final-dom.test.ts -t "promotes the last hidden block"`
Expected: FAIL — the toggle/rest nodes stay in the DOM and no block is promoted.

- [ ] **Step 3: Implement removal promotion**

In `ui-block.ts`, replace the `data.op === "remove"` branch of `onUiBlock` with:

```ts
  if (data.op === "remove") {
    pendingFor(feed).delete(id);
    if (!existing) return;
    const sibling = existing.nextElementSibling;
    const toggle = sibling?.classList.contains("ublock-more") ? (sibling as HTMLElement) : null;
    const rest = toggle?.nextElementSibling?.classList.contains("ublock-rest")
      ? (toggle.nextElementSibling as HTMLElement)
      : null;
    if (!toggle || !rest) {
      existing.remove();
      return;
    }
    const next = rest.querySelector(".ublock") as HTMLElement | null;
    if (next) existing.replaceWith(next);
    else existing.remove();
    const left = rest.querySelectorAll(".ublock").length;
    if (toggle.isConnected && left === 0) {
      toggle.remove();
      rest.remove();
    } else if (toggle.isConnected) {
      setUiBlockToggleCount(toggle, rest, left);
    }
    return;
  }
```

Extend the existing helper import at the top of `ui-block.ts`:

```ts
import { createUiBlockToggle, setUiBlockToggleCount } from "./ui-block-more.js";
```

`pluralCount`/`t` stay inside `ui-block-more.ts`; no new i18n import is needed here.

- [ ] **Step 4: Run the tests**

Run: `bun test tests/webui-ui-block-final-dom.test.ts`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/modules/webui/assets/js/feed/ui-block.ts tests/webui-ui-block-final-dom.test.ts
git commit -m "fix(webui): promote hidden plugin block when visible one is removed"
```

---

### Task 4: History replay uses the same mount path

**Files:**
- Modify: `src/modules/webui/assets/js/feed/history.ts` (import ~line 25, `renderAssistantText` ~line 27)
- Test: `tests/webui-ui-block-final-dom.test.ts`

- [ ] **Step 1: Write the failing test**

Append inside the same describe block:

```ts
  it("replays one visible block with the same toggle after reload", async () => {
    const feed = mountTab("H2");
    const payload = {
      history: [
        { ts: "t1", kind: "user", text: "q" },
        { ts: "t2", kind: "tool_call", name: "pft", args: {}, toolCallId: "c1" },
        { ts: "t3", kind: "ui_block", block: blk("h1", "one") },
        { ts: "t4", kind: "ui_block", block: blk("h2", "two") },
        { ts: "t5", kind: "assistant", text: "final" },
      ],
    };
    (globalThis as Record<string, unknown>).fetch = async () =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    await history.loadHistory({ id: "H2", feed } as never);

    const toggle = feed.querySelector("button.ublock-more") as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.textContent).toContain("1 block");
    expect((feed.querySelector(".ublock-rest .ublock") as HTMLElement).textContent).toBe("one");
    toggle.click();
    expect((feed.querySelector(".ublock-rest") as HTMLElement).classList.contains("hidden")).toBe(false);
  });
```

- [ ] **Step 2: Verify it fails**

Run: `bun test tests/webui-ui-block-final-dom.test.ts -t "replays one visible block"`
Expected: FAIL — history renders both blocks with no toggle.

- [ ] **Step 3: Switch history to `mountUiBlocks`**

In `history.ts`, replace:

```ts
import { mountUiBlock } from "./ui-block.js";
```

with:

```ts
import { mountUiBlock, mountUiBlocks, type UiBlock } from "./ui-block.js";
```

In `renderAssistantText`, replace:

```ts
  let after: HTMLElement | null = root;
  for (const entry of blocks) {
    if (entry.block) after = mountUiBlock(feed, entry.block, after);
  }
```

with:

```ts
  const visible: Dict[] = blocks.filter((entry) => !!entry.block);
  if (visible.length) mountUiBlocks(feed, visible as UiBlock[], root);
```

`mountUiBlock` stays imported for the `inlineBlocks` case in `renderHistory`.

- [ ] **Step 4: Run the tests**

Run: `bun test tests/webui-ui-block-final-dom.test.ts tests/webui-ui-block-history.test.ts tests/webui/answer-rail-dom.test.ts`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/modules/webui/assets/js/feed/history.ts tests/webui-ui-block-final-dom.test.ts
git commit -m "fix(webui): replay plugin block toggle from history"
```

---

### Task 5: Docs, gates and live verification

**Files:**
- Modify: `docs/plugins.md` (Web UI Bridge section, ~line 460)
- Verify: `tests/webui-ui-block-final-dom.test.ts`, `tests/webui-ui-block-dom.test.ts`, i18n and docs gates

- [ ] **Step 1: Update docs**

Replace the current `anchor` note with:

```md
- `anchor: { tool }` — поле сохраняется для совместимости, но позицию не задаёт: блоки хода идут после финального текста. Виден последний по emit блок, остальные открываются одной строкой «ещё N блоков · показать/скрыть» ([спека](./specs/2026-12-03-webui-plugin-ui-compact-design.md)).
```

- [ ] **Step 2: Run targeted tests**

Run:

```bash
bun test tests/webui-ui-block-final-dom.test.ts tests/webui-ui-block-dom.test.ts tests/webui-ui-block-history.test.ts tests/plugins/web-ui-bridge.test.ts tests/i18n.test.ts tests/webui-i18n.test.ts tests/docs-link-check.test.ts tests/docs-consistency.test.ts
```

Expected: all pass; i18n dictionaries symmetric; doc links resolve.

- [ ] **Step 3: Run quality gates**

Run:

```bash
bun run typecheck && bun run typecheck:frontend && bun test tests/arch tests/output --timeout 20000 && bun run lint && bun run fallow && bun run quality:harness
```

Expected: all green. (`--timeout 20000` is used because `tests/arch/single-verification-path.test.ts` is near the 5s default even on clean `dev`.)

- [ ] **Step 4: Live browser check**

Start isolated `mma web` with the configured `opencode-go` / `hy4-flash` config, send a prompt calling `tasks.list` and `tasks.get`, and verify with `browse.eval`:
- during the run: `document.querySelectorAll('#msgs .ublock').length === 0`;
- after `turn_end`: one visible `.ublock` directly after the final `.md`, one `button.ublock-more`, hidden task card inside `.ublock-rest`;
- after clicking the toggle: hidden block visible, label changes to «скрыть»; second click hides it again;
- after page reload: the same structure.

- [ ] **Step 5: Commit**

```bash
git add docs/plugins.md
git commit -m "docs: describe plugin block toggle"
```

---

## Self-review checklist

- [x] P-C1 → Task 2 (`mountUiBlocks` picks `blocks[blocks.length - 1]`)
- [x] P-C2 → Task 2 (hidden container with real `.ublock` nodes)
- [x] P-C3 → Task 1 + Task 2 (one button, show/hide via i18n)
- [x] P-C4 → Task 2 + Task 4 (one mount path)
- [x] P-C5 → unchanged `onUiBlock` `deferred: false` path
- [x] P-C6 → Task 3 (promotion + count update)
- [x] P-C7 → existing SSE idempotence tests + Task 3 update test
- [x] No placeholders, signatures match (`mountUiBlocks(feed, blocks, after?)`, `createUiBlockToggle(count)`)
