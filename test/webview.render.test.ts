/**
 * Renders the real webview bundle inside jsdom and drives it with host
 * messages, so Markdown/tool/permission rendering is covered without a GUI.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import * as path from "node:path";

const requireFromTest = createRequire(path.join(process.cwd(), "test", "index.js"));

const html = `<!DOCTYPE html><html><body>
  <div id="app">
    <header class="session-topbar" id="sessionTopbar">
      <div class="session-topbar-tabs" id="sessionTabsWrap">
        <div id="sessionTabs" class="session-tabs"></div>
        <button type="button" class="ghost session-topbar-scroll session-topbar-scroll-left" id="sessionTabsLeft"></button>
        <button type="button" class="ghost session-topbar-scroll session-topbar-scroll-right" id="sessionTabsRight"></button>
      </div>
      <div class="session-topbar-actions">
        <button id="plansButton" type="button"></button>
        <button id="sessionsButton"></button><button id="newButton"></button><button id="settingsButton"></button>
      </div>
      <div id="sessionMenu" class="menu hidden"></div>
      <div id="planMenu" class="menu plan-menu hidden" role="dialog">
        <div class="plan-menu-search-wrap">
          <input type="search" id="planSearch" class="plan-menu-search" />
        </div>
        <div class="plan-menu-body">
          <p id="planMenuHint" class="menu-empty hidden"></p>
          <div id="planMenuList"></div>
        </div>
      </div>
    </header>
    <div id="banner" class="banner hidden"></div>
    <div class="transcript-wrap">
      <div id="sessionLoader" class="session-loader hidden" aria-busy="false">
        <div class="session-loader-panel">
          <span class="session-loader-spinner codicon codicon-loading"></span>
          <p id="sessionLoaderText" class="session-loader-text"></p>
          <div class="session-loader-skeleton" aria-hidden="true">
            <div class="skel-row skel-user"></div>
            <div class="skel-row skel-assist"></div>
            <div class="skel-row skel-assist skel-short"></div>
          </div>
        </div>
      </div>
      <div id="sessionHome" class="session-home hidden" aria-hidden="true">
        <div class="session-home-inner">
          <button type="button" class="session-home-list-row" id="sessionHomeSettings">Settings</button>
          <div id="sessionHomeUsageBody" class="session-home-usage-body"></div>
          <div id="sessionHomeRecentList" class="session-home-list" role="list"></div>
        </div>
      </div>
      <main id="transcript"></main>
    </div>
    <footer class="composer">
      <div class="composer-box">
        <div id="contexts" class="composer-contexts hidden"></div>
        <div class="composer-body">
        <div class="composer-input-wrap">
          <div id="commandMenu" class="mention-menu command-menu hidden"></div>
          <div id="mentionMenu" class="mention-menu hidden"></div>
          <div id="composerField" class="composer-field">
            <div
              id="input"
              class="composer-editable is-empty"
              contenteditable="true"
              role="textbox"
              aria-multiline="true"
              data-placeholder="Ask Grok Build…"
            ></div>
          </div>
        </div>
        <div class="composer-user-nav">
          <button type="button" class="ghost composer-user-nav-btn" id="transcriptTop"></button>
          <button type="button" class="ghost composer-user-nav-btn" id="userMsgPrev"></button>
          <button type="button" class="ghost composer-user-nav-btn" id="userMsgNext"></button>
          <button type="button" class="ghost composer-user-nav-btn" id="transcriptBottom"></button>
        </div>
        </div>
        <div class="composer-row">
          <div class="composer-picker">
            <button type="button" class="composer-picker-btn" id="modeButton" aria-expanded="false"></button>
            <div id="modeMenu" class="menu composer-menu hidden"></div>
          </div>
          <div class="composer-picker composer-picker-model">
            <button type="button" class="composer-picker-btn" id="modelButton" aria-expanded="false"></button>
            <div id="modelMenu" class="menu composer-menu hidden"></div>
          </div>
          <button class="ghost hidden" id="fast"></button>
          <span class="attach-wrap">
            <button class="ghost" id="attach"></button>
            <div id="attachMenu" class="menu attach-menu hidden"></div>
          </span>
          <button class="ghost hidden" id="stop"></button>
          <button class="ghost" id="send"></button>
        </div>
      </div>
      <div id="usageWrap" class="composer-usage hidden" aria-label="用量">
        <div class="composer-usage-labels">
          <div class="composer-usage-item" data-usage-item="plan">
            <div class="composer-usage-label"><span>套餐用量</span><span class="composer-usage-value"></span></div>
          </div>
          <div class="composer-usage-item" data-usage-item="cursor">
            <div class="composer-usage-label"><span>cursor模型</span><span class="composer-usage-value"></span></div>
          </div>
          <div class="composer-usage-item" data-usage-item="other">
            <div class="composer-usage-label"><span>其它模型</span><span class="composer-usage-value"></span></div>
          </div>
        </div>
        <div class="composer-usage-bar" role="progressbar" aria-label="套餐用量" aria-valuemin="0" aria-valuemax="100"><div class="composer-usage-bar-fill"></div></div>
      </div>
    </footer>
  </div>
</body></html>`;

const dom = new JSDOM(html, { pretendToBeVisual: true });
const posted: any[] = [];
const globals = globalThis as any;
globals.window = dom.window;
globals.document = dom.window.document;
globals.Node = dom.window.Node;
globals.HTMLElement = dom.window.HTMLElement;
globals.MessageEvent = dom.window.MessageEvent;
globals.requestAnimationFrame = (callback: () => void) => setTimeout(callback, 0);
globals.acquireVsCodeApi = () => ({
  postMessage: (message: any) => posted.push(message),
  getState: () => undefined,
  setState: () => undefined,
});

requireFromTest(path.join(process.cwd(), "dist", "webview.js"));

const document = dom.window.document;
const transcript = document.querySelector("#transcript")!;

function host(message: any): void {
  dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data: message }));
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

const emptySession = {
  sessionId: "session-1",
  title: "Test chat",
  mode: "agent",
  modes: [
    { id: "agent", name: "Agent" },
    { id: "plan", name: "Plan" },
  ],
  model: "default[]",
  models: [
    { modelId: "default[]", name: "Auto" },
    { modelId: "gpt-5[fast=false]", name: "gpt-5" },
  ],
  connected: true,
};

const defaultViewExtras = {
  openTabs: [{ sessionId: "session-1", title: "Test chat", busy: false, openedAt: 1 }],
};

test("webview boots and asks the host for state", () => {
  assert.deepEqual(posted[0], { type: "ready" });
});

test("streaming respects manual scroll away from the bottom", async () => {
  host({
    type: "state",
    state: {
      session: emptySession,
      busy: true,
      contexts: [],
      sessions: [],
      connecting: false,
      compactChat: false,
      ...defaultViewExtras,
      items: [
        { kind: "user", id: "u1", text: "hello", contexts: [], at: 1 },
        { kind: "assistant", id: "a1", text: "start", streaming: true, at: 2 },
      ],
    },
  });
  await tick();
  const el = transcript as HTMLElement;
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 2000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 400 });
  el.scrollTop = 0;
  el.dispatchEvent(new dom.window.Event("scroll"));
  host({ type: "item.delta", id: "a1", text: " more text" });
  await tick();
  assert.equal(el.scrollTop, 0);

  el.scrollTop = 1490;
  el.dispatchEvent(new dom.window.Event("scroll"));
  host({ type: "item.delta", id: "a1", text: " tail" });
  await tick();
  assert.equal(el.scrollTop, 2000);
});

test("scroll near top requests older transcript rows when hasOlder", async () => {
  const many = Array.from({ length: 50 }, (_, index) => ({
    kind: "user" as const,
    id: `u-${index}`,
    text: `m${index}`,
    contexts: [],
    at: index,
  }));
  host({
    type: "state",
    state: {
      session: emptySession,
      busy: false,
      contexts: [],
      sessions: [],
      connecting: false,
      compactChat: false,
      ...defaultViewExtras,
      items: many.slice(25),
      transcript: { offset: 25, total: 50, hasOlder: true },
    },
  });
  await tick();
  assert.equal(transcript.querySelectorAll(".item-user").length, 25);
  posted.length = 0;
  transcript.scrollTop = 0;
  transcript.dispatchEvent(new dom.window.Event("scroll"));
  await tick();
  assert.deepEqual(posted.at(-1), { type: "loadOlderTranscript" });
});

test("renders markdown, tool cards, permission options and contexts", async () => {
  host({
    type: "state",
    state: {
      session: emptySession,
      busy: false,
      contexts: [],
      sessions: [],
      connecting: false,
      compactChat: false,
      ...defaultViewExtras,
      items: [
        { kind: "user", id: "u1", text: "hello", contexts: [{ label: "a.ts:1-2" }], at: 1 },
        { kind: "assistant", id: "a1", text: "**bold** and `code`", streaming: true, at: 2 },
        {
          kind: "tool",
          id: "t1",
          toolCallId: "call-1",
          title: "Edit src/a.ts",
          toolKind: "edit",
          status: "completed",
          input: '{"path":"src/a.ts"}',
          output: "done",
          diffs: [{ path: "/ws/src/a.ts", oldText: "a", newText: "b" }],
          locations: [{ path: "/ws/src/a.ts", line: 4 }],
          at: 3,
        },
        {
          kind: "permission",
          id: "p1",
          title: "Run command",
          options: [
            { optionId: "allow", name: "Allow once", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
          at: 4,
        },
        { kind: "notice", id: "n1", level: "warn", text: "careful", at: 5 },
      ],
    },
  });
  await tick();

  assert.match(
    document.querySelector<HTMLElement>(".session-tab.active .session-tab-label")?.textContent ?? "",
    /Test chat/,
  );
  assert.equal(document.querySelector("#modeButton")!.getAttribute("data-value"), "agent");
  assert.equal(document.querySelector("#modelButton")!.getAttribute("data-value"), "default[]");

  assert.match(transcript.textContent ?? "", /hello/);
  assert.match(transcript.textContent ?? "", /a\.ts:1-2/);
  const bold = transcript.querySelector(".md strong");
  assert.equal(bold?.textContent, "bold");
  assert.ok(transcript.querySelector(".md code"), "inline code should render");

  const tool = transcript.querySelector(".item-tool");
  assert.ok(tool, "tool card should render");
  assert.ok(tool!.querySelector(".file-edit-card"), "edit tool renders a flat file card");
  assert.match(tool!.textContent ?? "", /a\.ts/);
  assert.equal(tool!.querySelectorAll("[data-diff]").length, 1);
  assert.ok(tool!.querySelector(".diff-line.diff-del"), "edit preview should show removed line");
  assert.ok(tool!.querySelector(".diff-line.diff-add"), "edit preview should show added line");
  assert.ok(tool!.querySelector("button.file-edit-path[data-path]"), "edit filename should open the file");
  assert.match(tool!.textContent ?? "", /Review/);
  assert.ok(!tool!.querySelector("details.tool"), "edit with diff should not use collapsible tool shell");

  const permission = transcript.querySelector(".item-permission");
  assert.ok(permission, "permission card should render");
  assert.equal(permission!.querySelectorAll(".perm-btn").length, 2);

  assert.match(document.querySelector(".notice.warn")!.textContent ?? "", /careful/);
});

test("markdown tables scroll inside the message instead of widening the panel", async () => {
  host({
    type: "item.add",
    item: {
      kind: "assistant",
      id: "table-msg",
      text: "| Column A | Column B |\n| --- | --- |\n| one | two |",
      streaming: false,
      at: 9,
    },
  });
  await tick();
  assert.ok(transcript.querySelector(".md-table-scroll table"), "tables should be wrapped for local scroll");
});

test("streams deltas into the assistant message and updates tool status", async () => {
  host({ type: "item.delta", id: "a1", text: " plus **more**" });
  host({ type: "item.patch", id: "t1", patch: { status: "failed", title: "Edit src/a.ts (failed)" } });
  await tick();
  await tick();

  const assistant = transcript.querySelector("#transcript .item-assistant .md");
  assert.match(assistant!.textContent ?? "", /bold/);
  assert.match(assistant!.textContent ?? "", /plus/);
  assert.equal(transcript.querySelector(".file-edit-card .badge")?.textContent, "failed");
});

test("clicking a diff asks the host to open it", async () => {
  const diffButton = transcript.querySelector<HTMLButtonElement>("[data-diff]")!;
  diffButton.click();
  assert.deepEqual(posted.at(-1), { type: "openDiff", toolId: "t1", index: 0 });
});

test("clicking a permission option reports the choice", async () => {
  const allow = transcript.querySelector<HTMLButtonElement>(".perm-btn.allow_once")!;
  allow.click();
  assert.deepEqual(posted.at(-1), { type: "permission", id: "p1", optionId: "allow" });
});

test("question, plan approval and elicitation cards can be answered", async () => {
  host({
    type: "item.add",
    item: {
      kind: "question",
      id: "q-card",
      title: "Pick a path",
      questions: [
        {
          id: "q1",
          prompt: "Which file?",
          allowMultiple: false,
          options: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ],
        },
      ],
      at: 20,
    },
  });
  host({
    type: "item.add",
    item: {
      kind: "plan_approval",
      id: "plan-card",
      title: "Ship it",
      plan: "# Plan\nDo the work",
      todos: [{ id: "t1", content: "Write tests", status: "pending" }],
      at: 21,
    },
  });
  host({
    type: "item.add",
    item: {
      kind: "elicitation",
      id: "elicit-card",
      message: "Token required",
      mode: "form",
      fields: [{ name: "token", title: "Token", type: "string", required: true }],
      at: 22,
    },
  });
  await tick();

  const question = transcript.querySelector<HTMLElement>(".item-question")!;
  question.querySelector<HTMLInputElement>('input[value="b"]')!.checked = true;
  question.querySelector<HTMLButtonElement>('.interact-btn[data-action="answered"]')!.click();
  assert.deepEqual(posted.at(-1), {
    type: "interaction",
    id: "q-card",
    action: "answered",
    answers: [{ questionId: "q1", selectedOptionIds: ["b"] }],
  });

  transcript.querySelector<HTMLButtonElement>('.item-plan-approval .interact-btn[data-action="accepted"]')!.click();
  assert.deepEqual(posted.at(-1), { type: "interaction", id: "plan-card", action: "accepted" });

  const elicit = transcript.querySelector<HTMLElement>(".item-elicitation")!;
  elicit.querySelector<HTMLInputElement>('[data-field="token"]')!.value = "secret";
  elicit.querySelector<HTMLButtonElement>('.interact-btn[data-action="accept"]')!.click();
  assert.deepEqual(posted.at(-1), {
    type: "interaction",
    id: "elicit-card",
    action: "accept",
    content: { token: "secret" },
  });
});

test("sending a message posts the prompt and clears the composer", async () => {
  const input = document.querySelector<HTMLDivElement>("#input")!;
  input.textContent = "do it";
  input.classList.remove("is-empty");
  document.querySelector<HTMLButtonElement>("#send")!.click();
  assert.deepEqual(posted.at(-1), { type: "send", text: "do it" });
  assert.equal(input.textContent, "");
});

test("contexts render as removable chips", async () => {
  host({
    type: "contexts",
    contexts: [{ id: "c1", kind: "selection", label: "a.ts:1-2", detail: "src/a.ts:1-2" }],
  });
  await tick();
  const chip = document.querySelector("#contexts .ctx-chip");
  assert.ok(chip, "context chip should render");
  chip!.querySelector<HTMLButtonElement>(".chip-remove")!.click();
  assert.deepEqual(posted.at(-1), { type: "removeContext", id: "c1" });
});

test("@ file mentions mix with text in the composer and send separately from the attach bar", async () => {
  const input = document.querySelector<HTMLDivElement>("#input")!;
  input.textContent = "check ";
  input.classList.remove("is-empty");
  host({
    type: "inlineMentionAdded",
    chip: { id: "m2", kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" },
  });
  await tick();
  const mentionSpacer = input.querySelector(".composer-token")?.nextSibling;
  assert.ok(mentionSpacer && mentionSpacer.nodeType === Node.TEXT_NODE, "spacer after inline chip");
  input.appendChild(document.createTextNode(" please"));
  assert.equal(document.querySelectorAll("#contexts .ctx-chip").length, 0);
  const inline = input.querySelector(".composer-token");
  assert.ok(inline, "mention chip should live inside the editable composer");
  const postsBeforeRemove = posted.length;
  inline!.querySelector<HTMLButtonElement>(".chip-remove")!.click();
  await tick();
  assert.equal(input.querySelectorAll(".composer-token").length, 0);
  assert.equal(posted.length, postsBeforeRemove, "inline mention remove should stay local");

  input.textContent = "again ";
  host({
    type: "inlineMentionAdded",
    chip: { id: "m3", kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" },
  });
  await tick();
  document.querySelector<HTMLButtonElement>("#send")!.click();
  assert.deepEqual(posted.at(-1), {
    type: "send",
    text: "again",
    mentions: [{ id: "m3", kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" }],
    parts: [
      { type: "text", text: "again " },
      {
        type: "mention",
        mention: { kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" },
      },
    ],
  });
});

// AI-assisted: sent @ files stay inline with the user text instead of stacking on the bubble top
test("user bubble keeps @ file chips in the original composer order", async () => {
  host({
    type: "item.add",
    item: {
      kind: "user",
      id: "u-inline",
      text: "check please",
      contexts: [{ kind: "selection", label: "sel.ts:1-2", detail: "src/sel.ts:1-2" }],
      parts: [
        { type: "text", text: "check " },
        { type: "mention", mention: { kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" } },
        { type: "text", text: " please" },
      ],
      at: 20,
    },
  });
  await tick();

  const bubble = document.querySelector('.item-user[data-id="u-inline"] .bubble');
  assert.ok(bubble, "user bubble should render");
  const topChips = bubble!.querySelectorAll(":scope > .msg-contexts .ctx-chip");
  assert.equal(topChips.length, 1, "attach-bar chips stay at the bubble top");
  assert.match(topChips[0]!.textContent ?? "", /sel\.ts/);

  const body = bubble!.querySelector(".user-text")!;
  const inline = body.querySelector(".msg-inline-chip");
  assert.ok(inline, "inline mention chip should render inside the message text");
  assert.equal(body.querySelector(".msg-contexts"), null);
  const order = [...body.childNodes].map((node) =>
    node.nodeType === dom.window.Node.TEXT_NODE
      ? node.textContent
      : (node as HTMLElement).classList.contains("msg-inline-chip")
        ? "chip"
        : node.nodeName,
  );
  assert.deepEqual(order, ["check ", "chip", " please"]);
  assert.match(inline!.textContent ?? "", /src\/b\.ts/);

  const css = await import("node:fs/promises").then((fs) =>
    fs.readFile(path.join(process.cwd(), "src", "webview", "style.css"), "utf8"),
  );
  const chipRule = /(?:^|\n)\.ctx-chip\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(chipRule, /height:\s*18px/);
  assert.match(chipRule, /font-size:\s*12px/);
  const tokenRule = /\.composer-editable \.composer-token\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(tokenRule, /height:\s*18px/);
  assert.match(tokenRule, /max-height:\s*18px/);
});

test("busy state shows stop but keeps send for follow-up prompts", async () => {
  host({ type: "busy", busy: true });
  assert.ok(!document.querySelector("#stop")!.classList.contains("hidden"));
  assert.ok(!document.querySelector("#send")!.classList.contains("hidden"));
  host({ type: "busy", busy: false });
  assert.ok(document.querySelector("#stop")!.classList.contains("hidden"));
});

test("links @file mentions to the editor, but not inside code", async () => {
  host({
    type: "item.add",
    item: {
      kind: "assistant",
      id: "a2",
      text: "Look at @src/agent.ts:10-12 and `@src/ignored.ts:1`.\n\n```ts\n@src/also-ignored.ts\n```",
      streaming: false,
      at: 6,
    },
  });
  await tick();

  const link = document.querySelector<HTMLAnchorElement>('.item-assistant a[href^="#file="]');
  assert.ok(link, "the mention should become a link");
  assert.equal(link!.textContent, "@src/agent.ts:10-12");
  assert.equal(transcript.querySelectorAll('.item-assistant a[href^="#file="]').length, 1);

  link!.click();
  assert.deepEqual(posted.at(-1), {
    type: "openFile",
    path: "src/agent.ts",
    line: 10,
    endLine: 12,
  });
});

test("markdown file links open in the editor", async () => {
  host({
    type: "item.add",
    item: {
      kind: "assistant",
      id: "a-file-link",
      text: "See [emit](internal/notify/emit.go) for details.",
      streaming: false,
      at: 7,
    },
  });
  await tick();

  const link = document.querySelector<HTMLAnchorElement>(
    '.item[data-id="a-file-link"] a[href^="#file="]',
  );
  assert.ok(link, "relative file path should rewrite to #file= link");
  link!.click();
  assert.deepEqual(posted.at(-1), {
    type: "openFile",
    path: "internal/notify/emit.go",
  });
});

test("context chip click opens the file range in the editor", async () => {
  host({
    type: "contexts",
    contexts: [
      {
        id: "c2",
        kind: "selection",
        label: "a.ts:4-6",
        detail: "src/a.ts:4-6",
        path: "/ws/src/a.ts",
        range: { start: 4, end: 6 },
      },
    ],
  });
  await tick();
  const label = document.querySelector<HTMLElement>("#contexts .ctx-label");
  assert.ok(label, "chip label should render");
  label!.click();
  assert.deepEqual(posted.at(-1), {
    type: "openFile",
    path: "/ws/src/a.ts",
    line: 4,
    endLine: 6,
  });
});

test("thinking block streams expanded then collapses with duration label", async () => {
  host({
    type: "item.add",
    item: {
      kind: "thinking",
      id: "think-1",
      text: "Considering options.",
      streaming: true,
      at: Date.now() - 2_500,
    },
  });
  await tick();
  const details = transcript.querySelector<HTMLDetailsElement>("details.thinking");
  assert.ok(!details?.open, "thinking stays collapsed by default");
  assert.match(details!.querySelector(".thinking-label")!.textContent ?? "", /Thinking/);
  assert.ok(details!.querySelector(".thinking-spinner"));

  host({
    type: "item.patch",
    id: "think-1",
    patch: { streaming: false, endedAt: Date.now() },
  });
  await tick();
  assert.equal(details!.open, false, "finished thought should collapse");
  assert.match(details!.querySelector(".thinking-label")!.textContent ?? "", /Thought for \d+s/);
  assert.ok(!details!.querySelector(".thinking-spinner"));
});

test("think tool uses the lightweight thought block shell", async () => {
  host({
    type: "item.add",
    item: {
      kind: "tool",
      id: "think-tool",
      toolCallId: "call-think",
      title: "Think step",
      toolKind: "think",
      status: "completed",
      output: "Internal monologue.",
      diffs: [],
      locations: [],
      at: Date.now() - 800,
      completedAt: Date.now(),
    },
  });
  await tick();
  assert.ok(transcript.querySelector(".item-thought-tool details.thinking-tool"));
  assert.ok(!transcript.querySelector(".item-thought-tool details.tool"));
  assert.match(transcript.textContent ?? "", /Internal monologue/);
});

test("search tool collapses when complete and shows match files in summary", async () => {
  host({
    type: "item.add",
    item: {
      kind: "tool",
      id: "t-search",
      toolCallId: "call-search",
      title: "Grep pattern in src",
      toolKind: "search",
      status: "completed",
      input: JSON.stringify({ pattern: "foo", glob: "src/**" }),
      output: "src/a.ts:1:foo\nsrc/b.ts:2:foo",
      diffs: [],
      locations: [
        { path: "/ws/src/a.ts", line: 1 },
        { path: "/ws/src/b.ts", line: 2 },
      ],
      at: 8,
    },
  });
  await tick();
  const details = transcript.querySelector<HTMLDetailsElement>("details.tool-search");
  assert.ok(details, "search tool should render as collapsible card");
  assert.equal(details!.open, false, "completed search should start collapsed");
  assert.ok(details!.querySelector(".tool-summary-locations [data-path='/ws/src/a.ts']"));
  assert.ok(!(details!.textContent ?? "").includes("src/a.ts:1:foo"), "grep output should not be inlined");
});

test("execute tool expands while running", async () => {
  host({
    type: "item.add",
    item: {
      kind: "tool",
      id: "t-run",
      toolCallId: "call-run",
      title: "Run command",
      toolKind: "execute",
      status: "in_progress",
      input: JSON.stringify({ command: "npm test" }),
      diffs: [],
      locations: [],
      at: 9,
    },
  });
  await tick();
  const details = transcript.querySelector<HTMLDetailsElement>("details.tool-execute");
  assert.ok(details?.open, "running execute tool should stay expanded");
  assert.match(details!.textContent ?? "", /npm test/);
  assert.equal(details!.querySelector(".tool-command-line")?.textContent, "npm test");
  assert.equal(details!.textContent?.includes("Input"), false);
});

test("in-progress edit defers diff preview until completed", async () => {
  host({
    type: "item.add",
    item: {
      kind: "tool",
      id: "t-edit-stream",
      toolCallId: "call-edit-stream",
      title: "Edit src/c.ts",
      toolKind: "edit",
      status: "in_progress",
      diffs: [{ path: "/ws/src/c.ts", oldText: "const x = 1;", newText: "const x = 2;" }],
      locations: [],
      at: 21,
    },
  });
  await tick();
  const card = transcript.querySelector('[data-id="t-edit-stream"] .file-edit-card');
  assert.ok(card, "streaming edit card should render");
  assert.match(card!.textContent ?? "", /Editing…/);
  assert.equal(card!.querySelector(".diff-line"), null, "diff lines should be deferred while streaming");

  host({
    type: "item.patch",
    id: "t-edit-stream",
    patch: { status: "completed" },
  });
  await tick();
  const doneCard = transcript.querySelector('[data-id="t-edit-stream"] .file-edit-card');
  assert.ok(doneCard!.querySelector(".diff-line.diff-add"), "completed edit should render diff preview");
});

test("fetch tool shows URL only, not response body", async () => {
  host({
    type: "item.add",
    item: {
      kind: "tool",
      id: "fetch-1",
      toolCallId: "call-fetch",
      title: "Fetch docs",
      toolKind: "fetch",
      status: "completed",
      input: JSON.stringify({ url: "https://example.com/docs" }),
      fetchUrl: "https://example.com/docs",
      output: "<html>secret</html>",
      diffs: [],
      locations: [],
      at: 20,
    },
  });
  await tick();
  assert.ok(transcript.querySelector('.fetch-url-link[data-href="https://example.com/docs"]'));
  assert.ok(!(transcript.textContent ?? "").includes("secret"));
});

test("tool patch from generic collapsible to read replaces flat card", async () => {
  host({
    type: "item.add",
    item: {
      kind: "tool",
      id: "t-morph",
      toolCallId: "call-morph",
      title: "Tool",
      toolKind: "other",
      status: "in_progress",
      diffs: [],
      locations: [],
      at: 1,
    },
  });
  await tick();
  assert.ok(transcript.querySelector("details.tool"), "starts collapsible");

  host({
    type: "item.patch",
    id: "t-morph",
    patch: {
      toolKind: "read",
      status: "completed",
      title: "Read src/b.ts",
      locations: [{ path: "/ws/src/morph-target.ts" }],
    },
  });
  await tick();
  const row = transcript.querySelector('[data-id="t-morph"]');
  assert.ok(row?.classList.contains("item-tool-path-flat"), "should morph to flat read card");
  assert.ok(!row?.querySelector("details.tool"), "collapsible shell should be gone");
});

test("read tool shows a file link only, not read content", async () => {
  host({
    type: "item.add",
    item: {
      kind: "tool",
      id: "t2",
      toolCallId: "call-2",
      title: "Read src/b.ts",
      toolKind: "read",
      status: "completed",
      output: "export const secret = 1;",
      diffs: [],
      locations: [{ path: "/ws/src/b.ts", line: 7 }],
      at: 7,
    },
  });
  await tick();
  const tool = transcript.querySelector(".item-tool-path-flat");
  assert.ok(tool, "read tool should use flat card");
  assert.ok(!tool!.querySelector("details.tool"), "read tool should not be a collapsible dump");
  assert.ok(!(transcript.textContent ?? "").includes("export const secret"), "read output should not render");
  const row = transcript.querySelector('[data-id="t2"]');
  const button = row?.querySelector<HTMLButtonElement>('[data-path="/ws/src/b.ts"]');
  assert.ok(button, "file link should exist");
  button!.click();
  assert.deepEqual(posted.at(-1), { type: "openFile", path: "/ws/src/b.ts", line: 7 });
});

test("error state shows retry and log actions", async () => {
  host({
    type: "state",
    state: {
      session: { ...emptySession, connected: false },
      items: [],
      busy: false,
      contexts: [],
      sessions: [],
      connecting: false,
      compactChat: false,
      ...defaultViewExtras,
      error: "cursor-agent did not respond.",
    },
  });
  await tick();

  const errorBanner = document.querySelector("#banner.banner.error");
  assert.ok(errorBanner, "error banner should render");
  assert.match(errorBanner!.textContent ?? "", /did not respond/);

  errorBanner!.querySelector<HTMLButtonElement>('[data-banner-action="log"]')!.click();
  assert.deepEqual(posted.at(-1), { type: "showLog" });

  errorBanner!.querySelector<HTMLButtonElement>('[data-banner-action="retry"]')!.click();
  assert.deepEqual(posted.at(-1), { type: "retry" });
  assert.ok(document.querySelector("#banner")!.classList.contains("hidden"), "banner hides on retry");

  host({
    type: "state",
    state: {
      ...defaultViewExtras,
      session: emptySession,
      items: [],
      busy: false,
      contexts: [],
      sessions: [],
      connecting: false,
      compactChat: false,
    },
  });
  await tick();
  assert.ok(document.querySelector("#banner")!.classList.contains("hidden"), "banner clears once connected");
});

function usageItem(key: string): HTMLElement {
  return document.querySelector<HTMLElement>(`#usageWrap [data-usage-item="${key}"]`)!;
}

function usageItemValue(key: string): string {
  return usageItem(key).querySelector(".composer-usage-value")!.textContent ?? "";
}

function usageBarWidth(): string {
  return document.querySelector<HTMLElement>("#usageWrap .composer-usage-bar-fill")!.style.width;
}

test("shows usage bars at the bottom of the composer when connected, even before usage arrives", async () => {
  host({ type: "session", session: { ...emptySession } });
  await tick();
  const usage = document.querySelector<HTMLElement>("#usageWrap")!;
  assert.ok(!usage.classList.contains("hidden"), "usage bars should show when connected");
  assert.equal(usage.parentElement?.tagName, "FOOTER");
  assert.ok(usage.parentElement?.classList.contains("composer"), "usage bars sit inside the composer");
  assert.ok(usage.previousElementSibling?.classList.contains("composer-box"), "usage bars sit below the composer box");
  assert.equal(document.querySelector(".session-topbar #usageWrap"), null, "top bar no longer shows the usage ring");
  const labels = [...usage.querySelectorAll(".composer-usage-label > span:first-child")].map((node) => node.textContent);
  assert.deepEqual(labels, ["套餐用量", "cursor模型", "其它模型"]);
  const labelsRow = usage.querySelector(".composer-usage-labels")!;
  const sharedBar = usage.querySelector(".composer-usage-bar")!;
  assert.ok(labelsRow.compareDocumentPosition(sharedBar) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, "progress bar is below label row");
  assert.equal(usage.querySelectorAll(".composer-usage-bar").length, 1, "only one shared progress bar");
  for (const key of ["plan", "cursor", "other"]) {
    assert.equal(usageItemValue(key), "…");
    assert.equal(usageItem(key).dataset.state, "unknown");
  }
});

test("colors composer usage progress bars by percentage quarter", async () => {
  const cases: Array<[number, string, string]> = [
    [0, "0%", "green"],
    [25, "25%", "green"],
    [26, "26%", "blue"],
    [50, "50%", "blue"],
    [51, "51%", "yellow"],
    [75, "75%", "yellow"],
    [76, "76%", "red"],
    [100, "100%", "red"],
  ];
  for (const [used, label, level] of cases) {
    host({
      type: "session",
      session: {
        ...emptySession,
        usage: {
          used,
          size: 100,
          kind: "plan",
          planPools: [
            { name: "Cursor 模型", percent: used },
            { name: "其他模型", percent: used },
          ],
        },
      },
    });
    await tick();
    assert.equal(usageItemValue("plan"), label);
    assert.equal(usageItemValue("cursor"), label);
    assert.equal(usageItemValue("other"), label);
    const usage = document.querySelector<HTMLElement>("#usageWrap")!;
    assert.equal(usage.dataset.ringLevel, level, `${label} should use ${level}`);
    assert.equal(usageBarWidth(), `${used}%`);
  }

  host({
    type: "session",
    session: { ...emptySession, usage: { used: 0, size: 100, kind: "plan", planUnlimited: true } },
  });
  await tick();
  assert.equal(usageItemValue("plan"), "∞");
  assert.equal(document.querySelector<HTMLElement>("#usageWrap")!.dataset.ringLevel, "green");
  assert.equal(usageBarWidth(), "0%");

  host({ type: "session", session: { ...emptySession } });
  await tick();
  assert.equal(document.querySelector<HTMLElement>("#usageWrap")!.dataset.state, "unknown");
  assert.equal(document.querySelector<HTMLElement>("#usageWrap")!.dataset.ringLevel, undefined);
});

test("shows plan usage and model pool percentages on the composer usage bars", async () => {
  host({ type: "session", session: { ...emptySession } });
  await tick();
  host({
    type: "session",
    session: {
      ...emptySession,
      usage: {
        used: 42,
        size: 100,
        kind: "plan",
        planPools: [
          { name: "Cursor 模型", percent: 60 },
          { name: "其他模型", percent: 80 },
        ],
      },
    },
  });
  await tick();
  assert.equal(usageItemValue("plan"), "42%");
  assert.equal(usageItemValue("cursor"), "60%");
  assert.equal(usageItemValue("other"), "80%");
  assert.equal(usageBarWidth(), "42%", "shared bar reflects total plan usage only");
  assert.equal(document.querySelector<HTMLElement>("#usageWrap")!.dataset.ringLevel, "blue");

  host({ type: "session", session: { ...emptySession, usage: { used: 50_000, size: 200_000, kind: "context" } } });
  await tick();
  assert.equal(usageItemValue("plan"), "—", "context usage is not labeled as plan usage");
  assert.equal(usageItemValue("cursor"), "—");
  assert.equal(usageItemValue("other"), "—");
});

test("fast toggle reflects the model parameter and reports changes", async () => {
  host({
    type: "session",
    session: { ...emptySession, model: "composer-2.5[fast=false]", fast: false },
  });
  await tick();
  const fastButton = document.querySelector<HTMLButtonElement>("#fast")!;
  assert.ok(!fastButton.classList.contains("hidden"), "fast toggle should be visible");
  assert.ok(!fastButton.classList.contains("active"));

  fastButton.click();
  assert.deepEqual(posted.at(-1), { type: "setFast", enabled: true });

  host({ type: "session", session: { ...emptySession, model: "composer-2.5[fast=true]", fast: true } });
  await tick();
  assert.ok(fastButton.classList.contains("active"));

  host({ type: "session", session: { ...emptySession, model: "default[]" } });
  await tick();
  assert.ok(fastButton.classList.contains("hidden"), "no fast parameter means no toggle");
});

test("@ mention Enter does not pick a file while IME is composing", async () => {
  const input = document.querySelector<HTMLDivElement>("#input")!;
  const mentionMenu = document.querySelector<HTMLDivElement>("#mentionMenu")!;
  const before = posted.length;
  input.textContent = "see @src";
  input.classList.remove("is-empty");
  host({
    type: "fileSearchResults",
    requestId: 0,
    files: [{ path: "/ws/src/foo.ts", label: "foo.ts", description: "src/foo.ts" }],
  });
  await tick();
  assert.ok(!mentionMenu.classList.contains("hidden"));
  input.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true }),
  );
  assert.ok(!posted.slice(before).some((message) => message.type === "selectMention"), "IME Enter must not pick");
  assert.ok(!mentionMenu.classList.contains("hidden"), "menu stays open during IME composition");
});

test("@ in the composer opens an in-chat file search", async () => {
  const input = document.querySelector<HTMLDivElement>("#input")!;
  const before = posted.length;
  input.textContent = "look at @src";
  input.classList.remove("is-empty");
  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  const selection = dom.window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const search = posted.slice(before).find((message) => message.type === "searchFiles");
  assert.ok(search, "typing @ should search workspace files");
});

test("clearing removes the transcript", async () => {
  host({ type: "cleared" });
  assert.equal(transcript.children.length, 0);
});

test("plan card shows open button after planUri patch", async () => {
  host({
    type: "item.add",
    item: {
      kind: "plan",
      id: "plan-1",
      entries: [{ content: "PR1: inbox", priority: "medium", status: "pending" }],
      at: 1,
    },
  });
  await tick();
  assert.ok(!document.querySelector(".plan-card-open"), "open button hidden until planUri is known");

  host({
    type: "item.patch",
    id: "plan-1",
    patch: { planUri: "file:///tmp/demo.plan.md" },
  });
  await tick();
  const openBtn = document.querySelector<HTMLButtonElement>('.item[data-id="plan-1"] .plan-card-open');
  assert.ok(openBtn, "open button appears when planUri is bound");
  openBtn!.click();
  assert.deepEqual(posted.at(-1), { type: "openPlanLink", planUri: "file:///tmp/demo.plan.md" });
});

test("long streaming replies still render markdown, coalesced per animation frame", async () => {
  const pad = "x".repeat(2_600);
  const text = `${pad}\n\n**bold**`;
  host({
    type: "state",
    state: {
      session: emptySession,
      busy: true,
      contexts: [],
      sessions: [],
      connecting: false,
      compactChat: false,
      ...defaultViewExtras,
      items: [{ kind: "assistant", id: "long", text, streaming: true, at: 1 }],
    },
  });
  await tick();
  const md = transcript.querySelector(".item-assistant .md")!;
  assert.ok(md.querySelector("strong"), "markdown while streaming long text");
  assert.match(md.textContent ?? "", /bold/);
});

test("idle home hides the composer and shows usage with recent sessions", async () => {
  host({
    type: "state",
    state: {
      session: {
        ...emptySession,
        sessionId: null,
        connected: false,
        usage: {
          used: 42,
          size: 100,
          kind: "plan",
          planPools: [
            { name: "Cursor 模型", percent: 40 },
            { name: "其他模型", percent: 42 },
          ],
        },
      },
      items: [],
      busy: false,
      contexts: [],
      sessions: [
        { sessionId: "session-a", title: "Alpha chat", updatedAt: "2025-06-01T12:00:00Z" },
        { sessionId: "session-b", title: "Beta chat" },
      ],
      openTabs: [],
      connecting: false,
      compactChat: false,
    },
  });
  await tick();

  assert.ok(document.querySelector("footer.composer")!.classList.contains("hidden"), "composer hidden without tabs");
  assert.ok(!document.querySelector("#sessionTopbar")!.classList.contains("hidden"), "top bar visible on idle home (plans nav)");
  const home = document.querySelector<HTMLElement>("#sessionHome")!;
  assert.ok(!home.classList.contains("hidden"), "idle home visible");
  const usageBody = document.querySelector<HTMLElement>("#sessionHomeUsageBody")!;
  const usageText = usageBody.textContent ?? "";
  assert.equal(usageBody.dataset.ringLevel, "blue", "idle home usage bar uses quarter colors");
  assert.match(usageText, /42%/);
  assert.match(usageText, /Cursor: 40%/);
  assert.match(usageText, /其他: 42%/);
  assert.ok(!usageText.includes("模型"), "pool labels drop 模型");
  const rows = home.querySelectorAll("#sessionHomeRecentList .session-home-list-row");
  assert.equal(rows.length, 3, "new session row plus two history rows");
  (rows[0] as HTMLButtonElement).click();
  assert.deepEqual(posted.at(-1), { type: "newSession" });
  (rows[1] as HTMLElement).click();
  assert.deepEqual(posted.at(-1), { type: "loadSession", sessionId: "session-a", forceReload: true });
  const homeDelete = rows[1]!.querySelector<HTMLButtonElement>(".history-delete-btn");
  assert.ok(homeDelete, "idle home history rows include a delete button");
  homeDelete.click();
  assert.deepEqual(posted.at(-1), { type: "deleteSession", sessionId: "session-a" });
  document.querySelector<HTMLButtonElement>("#sessionHomeSettings")!.click();
  assert.deepEqual(posted.at(-1), { type: "openSettings" });
});

// AI-assisted: long titles in the history and plan dropdowns keep the full text available on hover
test("history and plan dropdown rows expose the full title on hover", async () => {
  const longSessionTitle =
    "对研发岗指标进行调整，去掉“任务逾期率”这个指标，并且将这个指标的分值分摊到其它指标。分摊的时候，质量类的指标占比重一些。";
  const longPlanTitle = '计划标题 "很长" <需要> 完整显示在悬停提示里，并且不能撑开下拉列表的宽度';

  host({
    type: "state",
    state: {
      session: emptySession,
      busy: false,
      contexts: [],
      sessions: [{ sessionId: "session-long", title: longSessionTitle }],
      connecting: false,
      compactChat: false,
      openTabs: [],
      items: [],
    },
  });
  await tick();

  const historyTitle = [...document.querySelectorAll<HTMLElement>("#sessionMenu .session-menu-row-title")].find(
    (title) => title.textContent === longSessionTitle,
  );
  assert.ok(historyTitle, "history dropdown lists the long session title");
  assert.equal(historyTitle.title, longSessionTitle, "history row tooltip is the full title");

  const homeTitle = [...document.querySelectorAll<HTMLElement>("#sessionHomeRecentList .session-home-list-title")].find(
    (title) => title.textContent === longSessionTitle,
  );
  assert.ok(homeTitle, "idle home history lists the long session title");
  assert.equal(homeTitle.title, longSessionTitle, "idle home title tooltip is the full title");

  document.querySelector<HTMLButtonElement>("#plansButton")!.click();
  host({
    type: "planCatalog",
    catalog: {
      recent: [{ uri: "file:///plans/long.plan.md", name: longPlanTitle, mtimeMs: 1, scope: "workspace" }],
    },
  });
  await tick();

  const planTitle = document.querySelector<HTMLElement>("#planMenu .plan-menu-row-title");
  assert.ok(planTitle, "plan dropdown lists the plan title");
  assert.equal(planTitle.textContent, longPlanTitle);
  assert.equal(planTitle.getAttribute("title"), longPlanTitle, "plan title tooltip is the full title");
  assert.ok(
    document.querySelector("#planMenu .history-delete-btn"),
    "plan dropdown rows include a delete button",
  );

  const css = await import("node:fs/promises").then((fs) =>
    fs.readFile(path.join(process.cwd(), "src", "webview", "style.css"), "utf8"),
  );
  const sessionMenuRule = /#sessionMenu\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(sessionMenuRule, /max-width:\s*min\(320px,\s*calc\(100vw - 12px\)\)/);
  assert.match(sessionMenuRule, /overflow-x:\s*hidden/);
  const planMenuRule = /\.menu\.plan-menu\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(planMenuRule, /max-width:\s*min\(320px,\s*92vw\)/);
  const planTitleRule = /\.plan-menu-row-title\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(planTitleRule, /text-overflow:\s*ellipsis/);
  assert.match(planTitleRule, /white-space:\s*nowrap/);
});

// AI-assisted: delete buttons on history and plan rows post delete messages without opening the item
test("history and plan delete buttons post delete messages", async () => {
  host({
    type: "state",
    state: {
      session: emptySession,
      busy: false,
      contexts: [],
      sessions: [{ sessionId: "session-del", title: "Delete me" }],
      connecting: false,
      compactChat: false,
      openTabs: [],
      items: [],
    },
  });
  await tick();

  const sessionsButton = document.querySelector<HTMLButtonElement>("#sessionsButton")!;
  if (document.querySelector("#sessionMenu")!.classList.contains("hidden")) {
    sessionsButton.click();
  }
  await tick();
  const sessionDelete = document.querySelector<HTMLButtonElement>("#sessionMenu .history-delete-btn");
  assert.ok(sessionDelete, "history dropdown rows include a delete button");
  sessionDelete.click();
  assert.deepEqual(posted.at(-1), { type: "deleteSession", sessionId: "session-del" });

  const plansButton = document.querySelector<HTMLButtonElement>("#plansButton")!;
  if (document.querySelector("#planMenu")!.classList.contains("hidden")) {
    plansButton.click();
  }
  host({
    type: "planCatalog",
    catalog: {
      recent: [{ uri: "/tmp/demo.plan.md", name: "Demo plan", mtimeMs: 1, scope: "workspace" }],
    },
  });
  await tick();
  const planDelete = document.querySelector<HTMLButtonElement>("#planMenu .history-delete-btn");
  assert.ok(planDelete, "plan dropdown rows include a delete button");
  planDelete.click();
  assert.deepEqual(posted.at(-1), { type: "deletePlan", path: "/tmp/demo.plan.md" });
});
