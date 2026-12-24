/**
 * A small `vscode` API stub good enough to run the bundled extension in a
 * plain Node process. Deliberately dumb: it records interactions so tests can
 * assert what the extension did.
 */
import { createRequire } from "node:module";
import * as path from "node:path";
import * as fs from "node:fs";

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface StubState {
  settings: Record<string, unknown>;
  logs: string[];
  messages: { kind: string; text: string }[];
  contextKeys: Record<string, unknown>;
  executedCommands: { id: string; args: unknown[] }[];
  openedExternal: string[];
  diffs: { title: string }[];
  workspaceState: Map<string, unknown>;
  viewProviders: Map<string, any>;
  panels: any[];
  activeEditor: any;
  quickPickResult: any;
  diagnostics: any[];
  tabGroups: { tabs: { input: unknown }[] }[];
}

export function createStubState(settings: Record<string, unknown>): StubState {
  return {
    settings,
    logs: [],
    messages: [],
    contextKeys: {},
    executedCommands: [],
    openedExternal: [],
    diffs: [],
    workspaceState: new Map(),
    viewProviders: new Map(),
    panels: [],
    activeEditor: undefined,
    quickPickResult: undefined,
    diagnostics: [],
    tabGroups: [],
  };
}

const disposable = { dispose() {} };

function makeUri(fsPath: string): any {
  return {
    fsPath,
    scheme: "file",
    path: fsPath,
    toString: () => `file://${fsPath}`,
    with: (change: any) => makeUri(change.path ?? fsPath),
  };
}

export function createVscodeStub(state: StubState): any {
  const eventShim = () => disposable;

  class EventEmitter {
    event = () => disposable;
    fire() {}
    dispose() {}
  }

  class CancellationTokenSource {
    private listeners: (() => void)[] = [];
    token: any = {
      isCancellationRequested: false,
      onCancellationRequested: (listener: () => void) => {
        this.listeners.push(listener);
        return disposable;
      },
    };
    cancel(): void {
      this.token.isCancellationRequested = true;
      for (const listener of this.listeners) listener();
    }
    dispose(): void {
      this.listeners = [];
    }
  }

  const logChannel = {
    name: "Grok Build",
    info: (message: string) => state.logs.push(`INFO ${message}`),
    warn: (message: string) => state.logs.push(`WARN ${message}`),
    error: (message: string) => state.logs.push(`ERROR ${message}`),
    debug: (message: string) => state.logs.push(`DEBUG ${message}`),
    trace: (message: string) => state.logs.push(`TRACE ${message}`),
    appendLine: (message: string) => state.logs.push(message),
    show() {},
    dispose() {},
  };

  class Position {
    readonly line: number;
    readonly character: number;
    constructor(line: number, character: number) {
      this.line = line;
      this.character = character;
    }
  }
  class Selection {
    readonly anchor: any;
    readonly active: any;
    constructor(anchor: any, active: any) {
      this.anchor = anchor;
      this.active = active;
    }
    get start() {
      return this.anchor;
    }
    get end() {
      return this.active;
    }
    get isEmpty() {
      return this.anchor.line === this.active.line && this.anchor.character === this.active.character;
    }
  }
  class Range {
    readonly start: any;
    readonly end: any;
    constructor(start: any, end: any) {
      this.start = start;
      this.end = end;
    }
  }

  const window: any = {
    createOutputChannel: () => logChannel,
    registerWebviewViewProvider: (id: string, provider: any) => {
      state.viewProviders.set(id, provider);
      return disposable;
    },
    showInformationMessage: async (text: string) => {
      state.messages.push({ kind: "info", text });
      return undefined;
    },
    showWarningMessage: async (text: string) => {
      state.messages.push({ kind: "warn", text });
      return undefined;
    },
    showErrorMessage: async (text: string) => {
      state.messages.push({ kind: "error", text });
      return undefined;
    },
    showQuickPick: async () => state.quickPickResult,
    showInputBox: async () => undefined,
    showOpenDialog: async () => undefined,
    showTextDocument: async (document: any) => ({
      document,
      selection: undefined,
      revealRange() {},
    }),
    createWebviewPanel: (_viewType: string, title: string) => {
      const panel: any = {
        title,
        webview: makeWebview(),
        visible: true,
        reveal() {},
        onDidDispose: () => disposable,
        dispose() {
          state.panels = state.panels.filter((entry: any) => entry !== panel);
        },
      };
      state.panels.push(panel);
      return panel;
    },
    withProgress: async (_options: any, task: any) =>
      task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: eventShim }),
    onDidCloseTerminal: eventShim,
    onDidChangeActiveTerminal: eventShim,
    registerTerminalProfileProvider: () => disposable,
    registerCustomEditorProvider: () => disposable,
    onDidChangeActiveTextEditor: eventShim,
    tabGroups: {
      get all() {
        return state.tabGroups;
      },
      close: async () => true,
    },
  };

  class TabInputText {
    uri: any;
    constructor(uri: any) {
      this.uri = uri;
    }
  }
  class TabInputTextDiff {
    modified: any;
    constructor(modified: any) {
      this.modified = modified;
    }
  }
  class TabInputCustom {
    uri: any;
    constructor(uri: any) {
      this.uri = uri;
    }
  }

  Object.defineProperty(window, "activeTextEditor", {
    get: () => state.activeEditor,
    set: (value) => {
      state.activeEditor = value;
    },
  });

  const workspace: any = {
    workspaceFolders: [
      {
        uri: makeUri(state.settings.__workspaceDir as string),
        name: "ws",
        index: 0,
      },
    ],
    getWorkspaceFolder: () => workspace.workspaceFolders[0],
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) => (key in state.settings ? state.settings[key] : fallback),
    }),
    onDidChangeConfiguration: eventShim,
    onDidChangeWorkspaceFolders: eventShim,
    workspaceState: {
      get: (key: string) => state.workspaceState.get(key),
      update: async (key: string, value: unknown) => {
        if (value === undefined) state.workspaceState.delete(key);
        else state.workspaceState.set(key, value);
      },
    },
    openTextDocument: async (arg: any) => {
      const makeDocument = (uri: any, content: string) => {
        const lines = content.split("\n");
        return {
          uri,
          getText: () => content,
          lineCount: lines.length,
          lineAt: (line: number) => ({ text: lines[line] ?? "" }),
        };
      };
      if (arg && typeof arg === "object" && "content" in arg) {
        return makeDocument(makeUri(`/virtual/${Math.random().toString(36).slice(2)}.txt`), String(arg.content));
      }
      const filePath = arg.fsPath ?? String(arg);
      const content = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
      return makeDocument(makeUri(filePath), content);
    },
  };

  const commands: any = {
    registerCommand: (id: string, handler: (...args: any[]) => any) => {
      state.executedCommands.push({ id: `register:${id}`, args: [] });
      registered.set(id, handler);
      return disposable;
    },
    executeCommand: async (id: string, ...args: any[]) => {
      state.executedCommands.push({ id, args });
      if (id === "setContext" && typeof args[0] === "string") {
        state.contextKeys[args[0]] = args[1];
      }
      if (id === "vscode.diff") {
        state.diffs.push({ title: String(args[2] ?? "") });
      }
      return undefined;
    },
  };

  const vscodeStub: any = {
    version: "1.90.0",
    EventEmitter,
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
    CancellationTokenSource,
    Uri: {
      file: (fsPath: string) => makeUri(fsPath),
      parse: (value: string) => ({ ...makeUri(value), toString: () => value }),
      joinPath: (base: any, ...parts: string[]) => makeUri(path.join(base.fsPath, ...parts)),
    },
    Position,
    Selection,
    Range,
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
    TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    TerminalLocation: { Panel: 1, Editor: 2 },
    ThemeIcon: class {
      readonly id: string;
      constructor(id: string) {
        this.id = id;
      }
    },
    TabInputText,
    TabInputTextDiff,
    TabInputCustom,
    window,
    workspace,
    commands,
    languages: { getDiagnostics: () => state.diagnostics },
    env: {
      openExternal: async (uri: any) => {
        state.openedExternal.push(String(uri));
        return true;
      },
    },
  };

  registered = new Map();
  vscodeStub.__registered = registered;
  return vscodeStub;
}

let registered = new Map<string, (...args: any[]) => any>();

export function registeredCommands(vscodeStub: any): Map<string, (...args: any[]) => any> {
  return vscodeStub.__registered as Map<string, (...args: any[]) => any>;
}

export function makeWebview() {
  const listeners: ((message: any) => void)[] = [];
  const webview: any = {
    options: {},
    html: "",
    messages: [] as any[],
    cspSource: "vscode-webview://test",
    asWebviewUri: (uri: any) => uri,
    postMessage: async (message: any) => {
      webview.messages.push(message);
      return true;
    },
    onDidReceiveMessage: (listener: (message: any) => void) => {
      listeners.push(listener);
      return disposable;
    },
    send: (message: any) => {
      for (const listener of listeners) listener(message);
    },
  };
  return webview;
}

export function installVscodeStub(stub: any): void {
  const Module = createRequire(process.cwd() + "/")("node:module");
  const original = (Module as any)._load;
  (Module as any)._load = function (request: string, ...rest: unknown[]) {
    if (request === "vscode") {
      return stub;
    }
    return original.call(this, request, ...(rest as []));
  };
}

export const requireFromTest = createRequire(path.join(process.cwd(), "test", "index.js"));

export async function waitFor(predicate: () => boolean, label: string, timeoutMs = 8000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}
