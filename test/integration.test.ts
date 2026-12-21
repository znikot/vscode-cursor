/**
 * End-to-end test: the bundled extension + a fake `cursor-agent acp` process,
 * driven through the webview message contract. Exercises ACP transport, the
 * transcript model, permission round-trips, mode/model switching, context
 * attachments, diffs and cancellation.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  createStubState,
  createVscodeStub,
  installVscodeStub,
  makeWebview,
  registeredCommands,
  requireFromTest,
  waitFor,
} from "./helpers/vscodeStub.ts";
import { PERMISSION_GRANT_ALLOW_ID } from "../src/permissionGrants.ts";

const workspaceDir = mkdtempSync(path.join(tmpdir(), "cursor-agent-acp-"));
const globalStorageDir = mkdtempSync(path.join(tmpdir(), "cursor-agent-global-"));
const promptLog = path.join(mkdtempSync(path.join(tmpdir(), "cursor-agent-log-")), "prompts.ndjson");
process.env.FAKE_ACP_LOG = promptLog;

const settings: Record<string, unknown> = {
  __workspaceDir: workspaceDir,
  executable: process.execPath,
  acpArgs: [path.join(process.cwd(), "test", "fixtures", "fake-acp-agent.mjs")],
  extraArgs: [],
  defaultMode: "agent",
  model: "",
  autoConnect: true,
  restoreLastSession: false,
  autoApprove: "never",
  maxContextChars: 20_000,
  env: {},
  terminalLocation: "panel",
  autoSubmitSelection: false,
  bracketedPaste: true,
  force: false,
};

const state = createStubState(settings);
const vscodeStub = createVscodeStub(state);
installVscodeStub(vscodeStub);

const extension = requireFromTest(path.join(process.cwd(), "dist", "extension.js"));

const context = {
  subscriptions: [] as { dispose(): void }[],
  extension: { packageJSON: { version: "0.2.0" } },
  extensionUri: vscodeStub.Uri.file(process.cwd()),
  globalStorageUri: vscodeStub.Uri.file(globalStorageDir),
  workspaceState: vscodeStub.workspace.workspaceState,
  globalState: vscodeStub.workspace.workspaceState,
};

/* ------------------------------- helpers --------------------------------- */

function hostMessages(webview: any): any[] {
  return webview.messages;
}

function lastMessageOfType(webview: any, type: string): any | undefined {
  const messages = hostMessages(webview).filter((message: any) => message.type === type);
  return messages[messages.length - 1];
}

function lastState(webview: any): any | undefined {
  return lastMessageOfType(webview, "state")?.state;
}

function pendingPermission(webview: any): any | undefined {
  return allItems(webview)
    .filter((item) => item.kind === "permission" && !item.resolved)
    .at(-1);
}

/** Latest session summary from either a full state or a session patch. */
function latestSession(webview: any): any | undefined {
  const session = lastMessageOfType(webview, "session")?.session;
  const stateSession = lastState(webview)?.session;
  const sessionIndex = hostMessages(webview).map((message: any) => message.type).lastIndexOf("session");
  const stateIndex = hostMessages(webview).map((message: any) => message.type).lastIndexOf("state");
  return sessionIndex > stateIndex ? session : stateSession;
}

function allItems(webview: any): any[] {
  const items = new Map<string, any>();
  for (const message of hostMessages(webview)) {
    if (message.type === "state") {
      items.clear();
      for (const item of message.state.items) items.set(item.id, item);
    } else if (message.type === "cleared") {
      items.clear();
    } else if (message.type === "item.add") {
      items.set(message.item.id, message.item);
    } else if (message.type === "item.patch") {
      const existing = items.get(message.id);
      if (existing) items.set(message.id, { ...existing, ...message.patch });
    } else if (message.type === "item.delta") {
      const existing = items.get(message.id);
      if (existing) items.set(message.id, { ...existing, text: `${existing.text}${message.text}` });
    }
  }
  return [...items.values()];
}

function prompts(): any[] {
  if (!existsSync(promptLog)) {
    return [];
  }
  return readFileSync(promptLog, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

async function waitForConnectedSession(webview: ReturnType<typeof makeWebview>): Promise<void> {
  await waitFor(() => {
    const state = lastState(webview);
    return Boolean(state && !state.connecting);
  }, "agent transport to finish connecting");
  if (!lastState(webview)?.session?.connected) {
    webview.send({ type: "newSession" });
  }
  await waitFor(() => Boolean(lastState(webview)?.session?.connected), "session to become connected");
}

function fakeEditor(filePath: string, text: string, languageId = "typescript") {
  const document = {
    uri: vscodeStub.Uri.file(filePath),
    languageId,
    getText: () => text,
    lineCount: text.split("\n").length,
  };
  return {
    document,
    selection: new vscodeStub.Selection(new vscodeStub.Position(1, 0), new vscodeStub.Position(2, 4)),
    selectionActive: true,
  };
}

/* --------------------------------- tests --------------------------------- */

test("restoring the last session does not deadlock startup", async (t) => {
  t.diagnostic("regression: connect() used to await loadSession() which awaited ensureReady()/connect()");
  settings.restoreLastSession = true;
  const workspaceKey = `file://${workspaceDir}`;
  state.workspaceState.set(`cursorAgent.lastSession:${workspaceKey}`, "session-1");
  state.workspaceState.set(`cursorAgent.openTabs:${workspaceKey}`, ["session-1"]);

  const restoreGlobalStorage = mkdtempSync(path.join(tmpdir(), "cursor-agent-global-restore-"));
  const restoreContext = {
    subscriptions: [] as { dispose(): void }[],
    extension: { packageJSON: { version: "0.1.0" } },
    extensionUri: vscodeStub.Uri.file(process.cwd()),
    globalStorageUri: vscodeStub.Uri.file(restoreGlobalStorage),
    workspaceState: vscodeStub.workspace.workspaceState,
    globalState: vscodeStub.workspace.workspaceState,
  };
  extension.activate(restoreContext);
  const provider = state.viewProviders.get("cursorAgent.chat");
  const webview = makeWebview();
  provider.resolveWebviewView({ webview, onDidDispose: () => ({ dispose() {} }), visible: true });

  await waitFor(() => Boolean(latestSession(webview)?.connected), "restored session to connect", 15_000);
  assert.equal(latestSession(webview).sessionId, "session-1");
  await waitFor(
    () => allItems(webview).some((item) => item.kind === "assistant" && item.text === "previous answer"),
    "replayed history",
  );

  for (const disposable of restoreContext.subscriptions) {
    disposable.dispose();
  }
  settings.restoreLastSession = false;
  void vscodeStub.workspace.workspaceState.update(`cursorAgent.lastSession:${workspaceKey}`, undefined);
  void vscodeStub.workspace.workspaceState.update(`cursorAgent.openTabs:${workspaceKey}`, undefined);
});

test("Cursor Agent chat end-to-end over ACP", async (t) => {
  extension.activate(context);
  assert.ok(state.viewProviders.has("cursorAgent.chat"), "the sidebar view provider should be registered");
  const commands = registeredCommands(vscodeStub);
  for (const id of [
    "cursorAgent.openChat",
    "cursorAgent.newSession",
    "cursorAgent.resumeSession",
    "cursorAgent.attachSelection",
    "cursorAgent.attachFile",
    "cursorAgent.attachDiagnostics",
    "cursorAgent.cancel",
    "cursorAgent.openInEditor",
    "cursorAgent.openTerminal",
    "cursorAgent.checkCli",
    "cursorAgent.showLog",
    "cursorAgent.openSettings",
  ]) {
    assert.ok(commands.has(id), `missing command ${id}`);
  }

  const provider = state.viewProviders.get("cursorAgent.chat");
  const webview = makeWebview();
  const view = { webview, onDidDispose: () => ({ dispose() {} }), visible: true };
  provider.resolveWebviewView(view);
  assert.match(webview.html, /webview\.js/, "the webview should load the bundled script");

  await t.test("connects and creates a session with modes and models", async () => {
    await waitForConnectedSession(webview);
    const session = lastState(webview).session;
    assert.equal(session.modes.length, 3);
    assert.deepEqual(
      session.modes.map((mode: any) => mode.id),
      ["agent", "plan", "ask"],
    );
    assert.equal(session.models.length, 3);
    assert.equal(session.mode, "agent");
    assert.equal(state.contextKeys["cursorAgent.busy"], false);
  });

  await t.test("streams a prompt, tool calls, a permission round-trip and the answer", async () => {
    webview.send({ type: "send", text: "do the thing" });
    await waitFor(() => Boolean(pendingPermission(webview)), "permission request to reach the webview");

    const permission = pendingPermission(webview);
    assert.equal(permission.title, "Edit src/a.ts");
    assert.deepEqual(
      permission.options.map((option: any) => option.optionId),
      ["allow-once", "reject-once", PERMISSION_GRANT_ALLOW_ID, "cursorAgent:grant:reject"],
    );

    const thinking = allItems(webview).find((item) => item.kind === "thinking");
    assert.match(thinking.text, /Considering/);

    const readTool = allItems(webview).find((item) => item.kind === "tool" && item.toolCallId === "t1");
    assert.equal(readTool.status, "completed");
    assert.equal(readTool.toolKind, "read");
    assert.equal(readTool.output, undefined);
    assert.equal(readTool.locations[0]?.path, "/tmp/ws/src/a.ts");
    assert.equal(readTool.locations[0]?.line, 3);

    webview.send({ type: "permission", id: permission.id, optionId: "allow-once" });
    await waitFor(
      () => allItems(webview).some((item) => item.kind === "assistant" && item.text.includes("fake agent")),
      "assistant answer",
    );
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "busy to clear");
    await waitFor(() => latestSession(webview)?.usage?.used === 12_000, "usage_update");

    const editTool = allItems(webview).find((item) => item.kind === "tool" && item.toolCallId === "t2");
    assert.equal(editTool.status, "completed");
    assert.equal(editTool.diffs.length, 1);
    assert.equal(editTool.diffs[0].newText, "export const a = 2;");

    const assistant = allItems(webview).find((item) => item.kind === "assistant");
    assert.equal(assistant.text, "Hello from the fake agent.");

    const sent = prompts();
    assert.equal(sent.length, 1);
    assert.deepEqual(
      sent[0].prompt.map((block: any) => block.type),
      ["text"],
    );
    assert.equal(sent[0].prompt[0].text, "do the thing");
  });

  await t.test("opens a diff for a tool edit", async () => {
    const editTool = allItems(webview).find((item) => item.kind === "tool" && item.toolCallId === "t2");
    assert.ok(editTool, "edit tool call should be present");
    webview.send({ type: "openDiff", toolId: editTool.id, index: 0 });
    await waitFor(() => state.diffs.length > 0, "diff to open");
    assert.match(state.diffs[0]!.title, /Agent changes|new file/);
  });

  await t.test("switches mode and model", async () => {
    webview.send({ type: "setMode", modeId: "plan" });
    await waitFor(() => latestSession(webview)?.mode === "plan", "mode switch");
    webview.send({ type: "setModel", modelId: "gpt-5[fast=false]" });
    await waitFor(() => latestSession(webview)?.model === "gpt-5[fast=false]", "model switch");
    assert.equal(latestSession(webview).fast, false);

    webview.send({ type: "setFast", enabled: true });
    await waitFor(() => latestSession(webview)?.model === "gpt-5[fast=true]", "fast toggle");
    assert.equal(latestSession(webview).fast, true);

    // Switching model keeps the Fast preference.
    webview.send({ type: "setModel", modelId: "default[]" });
    await waitFor(() => latestSession(webview)?.model === "default[]", "model reset");
    assert.equal(latestSession(webview).fast, undefined);
  });

  await t.test("lists and loads sessions", async () => {
    webview.send({ type: "listSessions" });
    await waitFor(() => (lastMessageOfType(webview, "sessions")?.sessions ?? []).length > 0, "session list");
    const sessions = lastMessageOfType(webview, "sessions").sessions;
    assert.equal(sessions[0].title, "File And Shell");

    webview.send({ type: "loadSession", sessionId: sessions[0].sessionId, forceReload: true });
    await waitFor(
      () => allItems(webview).some((item) => item.kind === "assistant" && item.text === "previous answer"),
      "replayed session history",
    );
    assert.ok(allItems(webview).some((item) => item.kind === "user" && item.text === "previous question"));
  });

  await t.test("attaches a selection and sends it as prompt context", async () => {
    state.activeEditor = fakeEditor(path.join(workspaceDir, "src", "a.ts"), "line one\nconst value = 42;\nline three");
    assert.ok(commands.has("cursorAgent.attachSelection"));
    await commands.get("cursorAgent.attachSelection")!();
    const contexts = lastMessageOfType(webview, "contexts")?.contexts ?? [];
    assert.equal(contexts.length, 1);
    assert.equal(contexts[0].kind, "selection");
    assert.match(contexts[0].label, /a\.ts:2-3/);

    const explainPromptCount = prompts().length;
    webview.send({ type: "send", text: "explain this" });
    await waitFor(() => prompts().length > explainPromptCount, "second prompt to reach the agent");
    const blocks = prompts().at(-1).prompt;
    assert.equal(blocks[0].type, "text");
    assert.match(blocks[0].text, /const value = 42;/);
    assert.match(blocks[0].text, /Selected typescript from src\/a\.ts:2-3/);
    assert.equal(blocks[blocks.length - 1].text, "explain this");

    // Make sure the run settles before the next subtest.
    await waitFor(() => Boolean(pendingPermission(webview)), "second permission request");
    const permission = pendingPermission(webview);
    webview.send({ type: "permission", id: permission.id, optionId: "reject-once" });
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "second run to finish");
    assert.ok(allItems(webview).some((item) => item.kind === "notice" && /Edit rejected/.test(item.text)));
  });

  await t.test("attaches a file as a resource link", async () => {
    state.activeEditor = fakeEditor(path.join(workspaceDir, "src", "b.ts"), "export const b = 2;", "typescript");
    await commands.get("cursorAgent.attachFile")!();
    const contexts = lastMessageOfType(webview, "contexts")?.contexts ?? [];
    assert.equal(contexts.at(-1).kind, "file");

    const filePromptCount = prompts().length;
    webview.send({ type: "send", text: "look at b" });
    await waitFor(() => prompts().length > filePromptCount, "third prompt");
    const blocks = prompts().at(-1).prompt;
    assert.equal(blocks[0].type, "resource_link");
    assert.match(blocks[0].uri, /src\/b\.ts$/);

    await waitFor(() => Boolean(pendingPermission(webview)), "third permission request");
    const permission = pendingPermission(webview);
    webview.send({ type: "permission", id: permission.id, optionId: "reject-once" });
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "third run to finish");
  });

  await t.test("sends a follow-up while the agent is busy", async () => {
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "idle before follow-up test");
    const countBefore = prompts().length;
    webview.send({ type: "send", text: "first prompt for interrupt" });
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === true, "first run to start");
    webview.send({ type: "send", text: "follow-up interrupt" });
    await waitFor(() => prompts().length >= countBefore + 2, "follow-up prompt to reach the agent");
    const latest = prompts().at(-1);
    assert.equal(latest.prompt.at(-1).text, "follow-up interrupt");
    await waitFor(() => Boolean(pendingPermission(webview)), "follow-up permission request");
    const permission = pendingPermission(webview);
    webview.send({ type: "permission", id: permission.id, optionId: "reject-once" });
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "follow-up run to finish");
    assert.ok(!allItems(webview).some((item) => item.kind === "notice" && /still responding/i.test(item.text)));
    assert.ok(!allItems(webview).some((item) => item.kind === "notice" && item.text === "Response stopped."));
    assert.ok(allItems(webview).some((item) => item.kind === "user" && item.text === "follow-up interrupt"));
  });

  await t.test("cancels a running turn", async () => {
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "previous run to finish");
    webview.send({ type: "send", text: "long running task" });
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === true, "run to start");
    webview.send({ type: "cancel" });
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "cancel to finish");
    assert.ok(allItems(webview).some((item) => item.kind === "notice" && item.text === "Response stopped."));
  });

  await t.test("starts a new session and clears the transcript", async () => {
    const sessionBefore = latestSession(webview)?.sessionId;
    webview.send({ type: "setModel", modelId: "gpt-5[fast=false]" });
    await waitFor(() => latestSession(webview)?.model === "gpt-5[fast=false]", "previous session uses another model");
    webview.send({ type: "newSession" });
    await waitFor(
      () => latestSession(webview)?.sessionId !== sessionBefore && latestSession(webview)?.title === "New chat",
      "new session title",
    );
    await waitFor(
      () => latestSession(webview)?.model === "gpt-5[fast=false]",
      "new session inherits the current session model",
    );
    assert.equal(allItems(webview).length, 0);
    assert.equal(state.workspaceState.size > 0, true);
  });

  await t.test("persists Always allow across sessions", async () => {
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "idle before grant test");
    webview.send({ type: "send", text: "first grant persistence" });
    await waitFor(() => Boolean(pendingPermission(webview)), "permission prompt");
    const permission = pendingPermission(webview);
    assert.ok(
      permission.options.some((option: { optionId: string }) => option.optionId === PERMISSION_GRANT_ALLOW_ID),
      "permission card should offer global Always allow",
    );
    webview.send({ type: "permission", id: permission.id, optionId: PERMISSION_GRANT_ALLOW_ID });
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "first turn after grant");

    const sessionBefore = latestSession(webview)?.sessionId;
    webview.send({ type: "newSession" });
    await waitFor(
      () => latestSession(webview)?.sessionId && latestSession(webview)?.sessionId !== sessionBefore,
      "new session for grant replay",
    );
    const promptCount = prompts().length;
    webview.send({ type: "send", text: "second after global grant" });
    await waitFor(() => prompts().length > promptCount, "prompt after global grant");
    assert.equal(pendingPermission(webview), undefined, "saved grant should skip another permission card");
    await waitFor(() => lastMessageOfType(webview, "busy")?.busy === false, "second session turn completes");
    extension.getChatControllerForTests().resetSavedPermissionGrants();
  });

  await t.test("shuts down cleanly", async () => {
    for (const disposable of context.subscriptions) {
      disposable.dispose();
    }
    extension.deactivate();
  });
});
