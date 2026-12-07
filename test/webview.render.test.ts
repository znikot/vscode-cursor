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
    <header>
      <div id="title">Cursor Agent</div>
      <div class="header-actions">
        <button id="sessionsButton"></button><button id="newButton"></button><button id="settingsButton"></button>
      </div>
      <div id="sessionMenu" class="menu hidden"></div>
    </header>
    <div id="banner" class="banner hidden"></div>
    <main id="transcript"></main>
    <div id="contexts" class="hidden"></div>
    <footer class="composer">
      <div class="composer-row"><select id="mode"></select><select id="model"></select></div>
      <textarea id="input"></textarea>
      <div class="composer-actions">
        <button id="attach"></button><span class="spacer"></span>
        <button id="stop" class="hidden"></button><button id="send"></button>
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

test("webview boots and asks the host for state", () => {
  assert.deepEqual(posted[0], { type: "ready" });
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

  assert.match(document.querySelector("#title")!.textContent ?? "", /Test chat/);
  assert.equal((document.querySelector("#mode") as HTMLSelectElement).value, "agent");
  assert.equal((document.querySelector("#model") as HTMLSelectElement).value, "default[]");

  assert.match(transcript.textContent ?? "", /hello/);
  assert.match(transcript.textContent ?? "", /a\.ts:1-2/);
  const bold = transcript.querySelector(".md strong");
  assert.equal(bold?.textContent, "bold");
  assert.ok(transcript.querySelector(".md code"), "inline code should render");

  const tool = transcript.querySelector(".item-tool");
  assert.ok(tool, "tool card should render");
  assert.match(tool!.textContent ?? "", /Edit src\/a\.ts/);
  assert.equal(tool!.querySelectorAll("[data-diff]").length, 1);
  assert.equal(tool!.querySelectorAll("[data-path]").length, 1);

  const permission = transcript.querySelector(".item-permission");
  assert.ok(permission, "permission card should render");
  assert.equal(permission!.querySelectorAll(".perm-btn").length, 2);

  assert.match(document.querySelector(".notice.warn")!.textContent ?? "", /careful/);
});

test("streams deltas into the assistant message and updates tool status", async () => {
  host({ type: "item.delta", id: "a1", text: " plus **more**" });
  host({ type: "item.patch", id: "t1", patch: { status: "failed", title: "Edit src/a.ts (failed)" } });
  await tick();

  const assistant = transcript.querySelector("#transcript .item-assistant .md");
  assert.match(assistant!.textContent ?? "", /bold/);
  assert.match(assistant!.textContent ?? "", /plus/);
  assert.equal(transcript.querySelector(".item-tool .badge")?.textContent, "failed");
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

test("sending a message posts the prompt and clears the composer", async () => {
  const input = document.querySelector<HTMLTextAreaElement>("#input")!;
  input.value = "do it";
  document.querySelector<HTMLButtonElement>("#send")!.click();
  assert.deepEqual(posted.at(-1), { type: "send", text: "do it" });
  assert.equal(input.value, "");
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

test("busy state toggles the send/stop buttons", async () => {
  host({ type: "busy", busy: true });
  assert.ok(!document.querySelector("#stop")!.classList.contains("hidden"));
  assert.ok(document.querySelector("#send")!.classList.contains("hidden"));
  host({ type: "busy", busy: false });
  assert.ok(document.querySelector("#stop")!.classList.contains("hidden"));
});

test("clearing removes the transcript", async () => {
  host({ type: "cleared" });
  assert.equal(transcript.children.length, 0);
});
