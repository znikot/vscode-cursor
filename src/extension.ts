import * as vscode from "vscode";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as path from "node:path";
import {
  buildSelectionPrompt,
  formatCommandLine,
  parseVersion,
  type AgentLaunchOptions,
} from "./agentArgs.ts";
import { getConfig, outputChannel, resolveLaunchOptions } from "./config.ts";
import { HeadlessRunner } from "./headless.ts";
import { AgentTerminalManager, basename, defaultCwd, registerTerminalProfile } from "./terminalSession.ts";

const execFileAsync = promisify(execFile);
const MAX_SELECTION_CHARS = 60_000;

let log: vscode.LogOutputChannel;
let terminals: AgentTerminalManager;
let headless: HeadlessRunner;
let statusBar: vscode.StatusBarItem;

export function activate(context: vscode.ExtensionContext): void {
  log = outputChannel();
  context.subscriptions.push(log);

  terminals = new AgentTerminalManager(log, context);
  context.subscriptions.push(terminals);

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = "cursorAgent.open";
  statusBar.name = "Cursor Agent";
  statusBar.show();
  context.subscriptions.push(statusBar);

  headless = new HeadlessRunner(log, () => updateStatusBar());
  context.subscriptions.push(headless);

  terminals.onDidChange(() => updateStatusBar());
  updateStatusBar();
  void vscode.commands.executeCommand("setContext", "cursorAgent.active", false);

  context.subscriptions.push(
    registerTerminalProfile(),
    vscode.commands.registerCommand("cursorAgent.open", () => openAgent()),
    vscode.commands.registerCommand("cursorAgent.openInPanel", () => openAgent({ location: "panel" })),
    vscode.commands.registerCommand("cursorAgent.openInFolder", () => openAgentInFolder()),
    vscode.commands.registerCommand("cursorAgent.newSession", () => terminals.newSession()),
    vscode.commands.registerCommand("cursorAgent.resumeSession", () => resumeSession()),
    vscode.commands.registerCommand("cursorAgent.sendSelection", () => sendSelection()),
    vscode.commands.registerCommand("cursorAgent.sendFile", (uri?: vscode.Uri) => sendFileReference(uri)),
    vscode.commands.registerCommand("cursorAgent.interrupt", () => interrupt()),
    vscode.commands.registerCommand("cursorAgent.restart", () => terminals.restart()),
    vscode.commands.registerCommand("cursorAgent.runPrompt", () => runPrompt()),
    vscode.commands.registerCommand("cursorAgent.cancelHeadless", () => {
      if (!headless.cancel()) {
        void vscode.window.showInformationMessage("Cursor Agent: no headless run in progress.");
      }
    }),
    vscode.commands.registerCommand("cursorAgent.showOutput", () => log.show(true)),
    vscode.commands.registerCommand("cursorAgent.checkCli", () => checkCli(true)),
  );

  log.info(`Cursor Agent CLI extension activated (cursor-agent: ${getConfig().executable}).`);
  // Non-blocking: verify the CLI is runnable and log the version.
  void checkCli(false);
}

export function deactivate(): void {
  // Disposables are owned by the extension context.
}

function updateStatusBar(): void {
  if (!statusBar) {
    return;
  }
  if (headless?.isRunning) {
    statusBar.text = "$(sync~spin) Cursor Agent";
    statusBar.tooltip = "A headless Cursor Agent run is in progress. Click to open the terminal.";
  } else if (terminals?.hasTerminals()) {
    statusBar.text = "$(sparkle) Agent";
    statusBar.tooltip = "Cursor Agent terminal is open. Click to focus it.";
  } else {
    statusBar.text = "$(sparkle) Agent";
    statusBar.tooltip = "Open the Cursor Agent terminal (cursor-agent CLI).";
  }
}

interface OpenAgentRequest {
  cwd?: string;
  location?: "editorSide" | "editorTab" | "panel";
  nameSuffix?: string;
  overrides?: Partial<AgentLaunchOptions>;
}

async function openAgent(request: OpenAgentRequest = {}): Promise<void> {
  const terminal = await terminals.open({
    cwd: request.cwd,
    location: request.location,
    overrides: request.overrides,
    nameSuffix: request.nameSuffix,
  });
  if (terminal) {
    log.info(`Agent terminal ready: ${terminal.name}`);
  } else {
    const pick = await vscode.window.showWarningMessage(
      "Cursor Agent needs a working directory. Open a folder first?",
      "Open Folder…",
    );
    if (pick === "Open Folder…") {
      await vscode.commands.executeCommand("vscode.openFolder");
    }
  }
}

async function openAgentInFolder(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: "Open Agent Here",
    title: "Select the working directory for Cursor Agent",
    defaultUri: (() => {
      const cwd = defaultCwd();
      return cwd ? vscode.Uri.file(cwd) : undefined;
    })(),
  });
  const folder = picked?.[0];
  if (!folder) {
    return;
  }
  await openAgent({ cwd: folder.fsPath, nameSuffix: basename(folder.fsPath) });
}

async function resumeSession(): Promise<void> {
  const cwd = defaultCwd();
  if (!cwd) {
    void vscode.window.showErrorMessage("Cursor Agent: open a folder first.");
    return;
  }
  await terminals.open({
    cwd,
    nameSuffix: "Resume",
    overrides: { resume: true },
  });
}

async function interrupt(): Promise<void> {
  if (!terminals.interrupt()) {
    void vscode.window.showInformationMessage("Cursor Agent: no agent terminal to interrupt.");
  }
}

function activeFileUri(arg?: vscode.Uri): vscode.Uri | undefined {
  if (arg) {
    return arg;
  }
  const editor = vscode.window.activeTextEditor;
  return editor?.document.uri;
}

function relativeToWorkspace(uri: vscode.Uri): string {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (folder) {
    return path.relative(folder.uri.fsPath, uri.fsPath) || path.basename(uri.fsPath);
  }
  return uri.fsPath;
}

async function ensureAgent(): Promise<boolean> {
  if (terminals.activeTerminal) {
    return true;
  }
  const choice = await vscode.window.showInformationMessage(
    "Cursor Agent terminal is not open yet.",
    "Open Agent",
    "Cancel",
  );
  if (choice !== "Open Agent") {
    return false;
  }
  const terminal = await terminals.open();
  if (!terminal) {
    return false;
  }
  // Let the TUI boot before typing into it.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  return true;
}

async function sendSelection(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showInformationMessage("Cursor Agent: no active editor.");
    return;
  }
  const selection = editor.selection;
  const text = selection.isEmpty ? "" : editor.document.getText(selection);
  if (text.trim().length === 0) {
    void vscode.window.showInformationMessage("Cursor Agent: select some code first.");
    return;
  }
  if (!(await ensureAgent())) {
    return;
  }

  const truncated = text.length > MAX_SELECTION_CHARS;
  const prompt = buildSelectionPrompt({
    relativePath: relativeToWorkspace(editor.document.uri),
    startLine: selection.start.line + 1,
    endLine: selection.end.line + 1,
    languageId: editor.document.languageId,
    text: truncated ? `${text.slice(0, MAX_SELECTION_CHARS)}\n… (truncated)` : text,
  });
  if (truncated) {
    log.warn(`Selection truncated to ${MAX_SELECTION_CHARS} characters.`);
  }
  terminals.sendToAgent(prompt);
}

async function sendFileReference(uri?: vscode.Uri): Promise<void> {
  const target = activeFileUri(uri);
  if (!target || target.scheme !== "file") {
    void vscode.window.showInformationMessage("Cursor Agent: no file selected.");
    return;
  }
  if (!(await ensureAgent())) {
    return;
  }
  const editor = vscode.window.activeTextEditor;
  const line = editor && editor.document.uri.toString() === target.toString() ? editor.selection.active.line + 1 : 1;
  const reference = `@${relativeToWorkspace(target).replace(/\\/g, "/")}:${line} `;
  terminals.sendToAgent(reference, { submit: false });
}

async function runPrompt(): Promise<void> {
  if (headless.isRunning) {
    const choice = await vscode.window.showWarningMessage(
      "A headless Cursor Agent run is already in progress.",
      "Cancel It",
      "Open Output",
    );
    if (choice === "Cancel It") {
      headless.cancel();
    } else if (choice === "Open Output") {
      log.show(true);
    }
    return;
  }

  const cwd = defaultCwd();
  if (!cwd) {
    void vscode.window.showErrorMessage("Cursor Agent: open a folder first.");
    return;
  }

  const prompt = await vscode.window.showInputBox({
    title: "Cursor Agent — headless run",
    prompt: "Prompt for cursor-agent --print (streams into the Cursor Agent output channel)",
    placeHolder: "e.g. Add unit tests for src/agentArgs.ts",
    ignoreFocusOut: true,
  });
  if (!prompt || prompt.trim().length === 0) {
    return;
  }

  const config = getConfig();
  log.show(true);
  log.info(`--- ${new Date().toLocaleTimeString()} · ${formatCommandLine(config.executable, ["--print", prompt.trim()])} ---`);

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Cursor Agent is working…",
      cancellable: true,
    },
    async (progress, token) => {
      const subscription = token.onCancellationRequested(() => headless.cancel());
      try {
        const result = await headless.run({
          prompt: prompt.trim(),
          cwd,
          overrides: resolveLaunchOptions(),
          onEvent: (event) => {
            if (event?.kind === "tool") {
              progress.report({ message: `${event.name}${event.detail ? `: ${event.detail}` : ""}` });
            }
          },
        });
        subscription.dispose();

        if (result.cancelled) {
          void vscode.window.showInformationMessage("Cursor Agent run cancelled.");
          return;
        }
        if (!result.ok) {
          void vscode.window
            .showErrorMessage(`Cursor Agent run failed (exit code ${result.exitCode ?? "unknown"}).`, "Show Output")
            .then((choice) => choice === "Show Output" && log.show(true));
          return;
        }
        const seconds = result.durationMs ? (result.durationMs / 1000).toFixed(1) : undefined;
        const resume = result.sessionId ? `Session: ${result.sessionId}` : "Run finished.";
        void vscode.window
          .showInformationMessage(
            `Cursor Agent finished${seconds ? ` in ${seconds}s` : ""}. ${resume}`,
            "Show Output",
          )
          .then((choice) => choice === "Show Output" && log.show(true));
      } finally {
        subscription.dispose();
      }
    },
  );
}

async function checkCli(notify: boolean): Promise<void> {
  const config = getConfig();
  try {
    const { stdout, stderr } = await execFileAsync(config.executable, ["--version"], { timeout: 20_000 });
    const version = parseVersion(`${stdout}\n${stderr}`) ?? stdout.trim();
    log.info(`cursor-agent ${version} found at ${config.executable}`);
    if (notify) {
      void vscode.window
        .showInformationMessage(`cursor-agent ${version} is available.`, "Open Agent")
        .then((choice) => {
          if (choice === "Open Agent") {
            void openAgent();
          }
        });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error(`cursor-agent not runnable: ${message}`);
    if (notify) {
      const choice = await vscode.window.showErrorMessage(
        `cursor-agent was not found ("${config.executable}"). Install the CLI or set "cursorAgent.executable".`,
        "Install Instructions",
        "Open Settings",
      );
      if (choice === "Install Instructions") {
        void vscode.env.openExternal(vscode.Uri.parse("https://cursor.com/docs/cli/overview"));
      } else if (choice === "Open Settings") {
        void vscode.commands.executeCommand("workbench.action.openSettings", "cursorAgent.executable");
      }
    }
  }
}
