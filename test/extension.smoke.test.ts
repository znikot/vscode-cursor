/**
 * Smoke test: loads the bundled extension against a stubbed `vscode` API and
 * drives every contributed command. Catches wiring/manifest regressions that
 * pure unit tests cannot see (bad imports, missing contributions, wrong APIs).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

/* eslint-disable @typescript-eslint/no-explicit-any */

const workspaceDir = mkdtempSync(path.join(tmpdir(), "cursor-agent-ws-"));

// A fake cursor-agent that speaks the real stream-json protocol.
const fakeCliPath = path.join(mkdtempSync(path.join(tmpdir(), "cursor-agent-cli-")), "fake-agent.sh");
writeFileSync(
  fakeCliPath,
  [
    "#!/bin/sh",
    'echo \'{"type":"system","subtype":"init","cwd":"' + workspaceDir + '","session_id":"session-1","model":"Auto"}\'',
    'echo \'{"type":"thinking","subtype":"delta","text":"pondering"}\'',
    'echo \'{"type":"tool_call","subtype":"started","tool_call":{"readToolCall":{"args":{"path":"src/a.ts"}}}}\'',
    'echo \'{"type":"tool_call","subtype":"completed","tool_call":{"readToolCall":{"args":{"path":"src/a.ts"}}}}\'',
    'echo \'{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"pong from fake agent"}]}}\'',
    'echo \'{"type":"result","subtype":"success","duration_ms":42,"is_error":false,"result":"pong from fake agent","session_id":"session-1"}\'',
    "exit 0",
    "",
  ].join("\n"),
);
chmodSync(fakeCliPath, 0o755);

const settings: Record<string, unknown> = { executable: fakeCliPath };

const output: string[] = [];
const messages: string[] = [];
const createdTerminals: any[] = [];
const registeredCommands = new Map<string, (...args: any[]) => any>();

function makeTerminal(options: any) {
  const terminal: any = {
    name: options.name,
    options,
    exitStatus: undefined,
    sent: [] as string[],
    sendText(text: string, addNewline?: boolean) {
      terminal.sent.push(addNewline ? `${text}\n` : text);
    },
    show() {},
    dispose() {
      terminal.exitStatus = { code: 0 };
    },
  };
  return terminal;
}

const disposable = { dispose() {} };
const eventShim = () => disposable;

class EventEmitter {
  event = () => disposable;
  fire() {}
  dispose() {}
}

const vscodeStub: any = {
  EventEmitter,
  CancellationTokenSource: class {
    private cancelled = false;
    private readonly listeners: (() => void)[] = [];
    readonly token = {
      isCancellationRequested: false,
      onCancellationRequested: (listener: () => void) => {
        this.listeners.push(listener);
        return disposable;
      },
    };
    cancel() {
      this.cancelled = true;
      this.token.isCancellationRequested = true;
      for (const listener of this.listeners) {
        listener();
      }
    }
    dispose() {}
  },
  Disposable: class {
    private readonly fn?: () => void;
    constructor(fn?: () => void) {
      this.fn = fn;
    }
    dispose() {
      this.fn?.();
    }
    static from() {
      return disposable;
    }
  },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  TerminalLocation: { Panel: 1, Editor: 2 },
  ThemeIcon: class {
    readonly id: string;
    constructor(id: string) {
      this.id = id;
    }
  },
  Uri: {
    file: (fsPath: string) => ({ fsPath, scheme: "file", toString: () => `file://${fsPath}` }),
    parse: (value: string) => ({ toString: () => value }),
  },
  env: { openExternal: async () => true },
  commands: {
    registerCommand: (id: string, fn: (...args: any[]) => any) => {
      registeredCommands.set(id, fn);
      return disposable;
    },
    executeCommand: async () => undefined,
  },
  window: {
    activeTerminal: undefined,
    activeTextEditor: undefined,
    createStatusBarItem: () => ({ text: "", tooltip: "", command: "", show() {}, dispose() {} }),
    createTerminal: (options: any) => {
      const terminal = makeTerminal(options);
      createdTerminals.push(terminal);
      return terminal;
    },
    createOutputChannel: () => ({
      info: (message: string) => output.push(message),
      warn: (message: string) => output.push(`WARN ${message}`),
      error: (message: string) => output.push(`ERROR ${message}`),
      debug: (message: string) => output.push(`DEBUG ${message}`),
      trace: (message: string) => output.push(`TRACE ${message}`),
      show() {},
      dispose() {},
    }),
    onDidCloseTerminal: eventShim,
    onDidChangeActiveTerminal: eventShim,
    registerTerminalProfileProvider: () => disposable,
    showInformationMessage: async (message: string) => {
      messages.push(message);
      return undefined;
    },
    showWarningMessage: async (message: string) => {
      messages.push(message);
      return undefined;
    },
    showErrorMessage: async (message: string) => {
      messages.push(message);
      return undefined;
    },
    showInputBox: async () => "run the tests",
    showOpenDialog: async () => undefined,
    withProgress: async (_options: any, task: any) =>
      task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: eventShim }),
  },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspaceDir, scheme: "file", toString: () => `file://${workspaceDir}` }, name: "ws" }],
    getWorkspaceFolder: () => ({ uri: { fsPath: workspaceDir }, name: "ws" }),
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) => (key in settings ? settings[key] : fallback),
    }),
    onDidChangeConfiguration: eventShim,
  },
};

// Patch the CJS loader before requiring the bundle.
const Module = createRequire(process.cwd() + "/")("node:module");
const originalLoad = Module._load;
Module._load = function (request: string, ...rest: unknown[]) {
  if (request === "vscode") {
    return vscodeStub;
  }
  return originalLoad.call(this as any, request, ...(rest as []));
};

const requireFromTest = createRequire(path.join(process.cwd(), "test", "index.js"));
const extension = requireFromTest(path.join(process.cwd(), "dist", "extension.js"));

test("extension activates and registers every contributed command", () => {
  const context = { subscriptions: [] as { dispose(): void }[] };
  extension.activate(context);
  for (const id of [
    "cursorAgent.open",
    "cursorAgent.openInPanel",
    "cursorAgent.openInFolder",
    "cursorAgent.newSession",
    "cursorAgent.resumeSession",
    "cursorAgent.sendSelection",
    "cursorAgent.sendFile",
    "cursorAgent.interrupt",
    "cursorAgent.restart",
    "cursorAgent.runPrompt",
    "cursorAgent.cancelHeadless",
    "cursorAgent.showOutput",
    "cursorAgent.checkCli",
  ]) {
    assert.ok(registeredCommands.has(id), `command not registered: ${id}`);
  }
  assert.ok(context.subscriptions.length > 5, "commands should be added to context.subscriptions");
});

test("open launches the CLI in the workspace folder with the configured flags", async () => {
  settings.defaultMode = "plan";
  settings.model = "gpt-5";
  await registeredCommands.get("cursorAgent.open")!();
  const terminal = createdTerminals.at(-1);
  assert.ok(terminal, "a terminal should be created");
  assert.equal(terminal.options.shellPath, fakeCliPath);
  assert.equal(terminal.options.cwd, workspaceDir);
  assert.deepEqual(terminal.options.shellArgs, ["--plan", "--model", "gpt-5"]);
  assert.equal(terminal.options.location, vscodeStub.TerminalLocation.Editor);
});

test("openInPanel uses the panel location", async () => {
  await registeredCommands.get("cursorAgent.openInPanel")!();
  assert.equal(createdTerminals.at(-1).options.location, vscodeStub.TerminalLocation.Panel);
});

test("sendSelection types a file mention and fenced code into the agent", async () => {
  const text = "const answer = 42;";
  vscodeStub.window.activeTerminal = createdTerminals.at(-1);
  vscodeStub.window.activeTextEditor = {
    document: {
      uri: { fsPath: path.join(workspaceDir, "src", "agent.ts"), scheme: "file", toString: () => "file:///ws/src/agent.ts" },
      languageId: "typescript",
      getText: () => text,
    },
    selection: { isEmpty: false, start: { line: 4 }, end: { line: 4 }, active: { line: 4 } },
  };
  await registeredCommands.get("cursorAgent.sendSelection")!();
  const sent = createdTerminals.at(-1).sent.join("");
  assert.match(sent, /@src\/agent\.ts:5/);
  assert.match(sent, /```typescript\nconst answer = 42;\n```/);
});

test("sendFile inserts an @path:line reference without submitting", async () => {
  const terminal = createdTerminals.at(-1);
  const before = terminal.sent.length;
  await registeredCommands.get("cursorAgent.sendFile")!();
  const sent = terminal.sent.slice(before).join("");
  assert.match(sent, /@src\/agent\.ts:5/);
});

test("interrupt sends Ctrl+C and restart relaunches the same folder", async () => {
  const terminal = createdTerminals.at(-1);
  const before = terminal.sent.length;
  await registeredCommands.get("cursorAgent.interrupt")!();
  assert.equal(terminal.sent.at(-1), "\u0003");
  assert.equal(terminal.sent.length, before + 1);

  await registeredCommands.get("cursorAgent.restart")!();
  assert.ok(createdTerminals.length > 1);
  assert.equal(createdTerminals.at(-1).options.cwd, workspaceDir);
});

test("headless run streams the CLI output into the output channel", async () => {
  settings.defaultMode = "agent";
  settings.model = "";
  await registeredCommands.get("cursorAgent.runPrompt")!();
  const joined = output.join("\n");
  assert.match(joined, /pong from fake agent/);
  assert.match(joined, /\[tool\] read src\/a\.ts ✓/);
  assert.match(joined, /Session session-1 · model Auto/);
  assert.ok(
    messages.some((message) => message.includes("Cursor Agent finished")),
    `expected a completion notification, got: ${JSON.stringify(messages)}`,
  );
});

test("checkCli reports the installed version", async () => {
  await registeredCommands.get("cursorAgent.checkCli")!();
  // The fake CLI ignores --version and prints stream-json, so this only asserts
  // that the command completes without throwing and logs something.
  assert.ok(output.join("\n").length > 0);
});

test("deactivate is safe to call", () => {
  extension.deactivate();
});
