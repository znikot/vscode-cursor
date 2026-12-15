import * as vscode from "vscode";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { formatCommandLine, parseVersion } from "./agentArgs.ts";
import { ChatController } from "./chat/controller.ts";
import { getConfig, workspaceCwd } from "./config.ts";
import { ChatPanelManager, ChatViewProvider } from "./views/chatViews.ts";
import { AgentTerminalManager, registerTerminalProfile } from "./terminalSession.ts";
import { registerPlanEditor } from "./plans/planEditorProvider.ts";
import { executeBuildPlan } from "./plans/buildPlan.ts";
import { isCursorPlanUri } from "./plans/planFileFormat.ts";

const execFileAsync = promisify(execFile);

let log: vscode.LogOutputChannel;
let controller: ChatController;
let chatView: ChatViewProvider;
let panelManager: ChatPanelManager;
let terminals: AgentTerminalManager;

export function activate(context: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel("Cursor Agent", { log: true });
  context.subscriptions.push(log);

  controller = new ChatController(context, log);
  chatView = new ChatViewProvider(controller, context.extensionUri);
  panelManager = new ChatPanelManager(controller, context.extensionUri);
  terminals = new AgentTerminalManager(log);

  registerPlanEditor(context, () => controller);

  context.subscriptions.push(
    controller,
    terminals,
    panelManager,
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewId, chatView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    registerTerminalProfile(),
    vscode.commands.registerCommand("cursorAgent.openChat", () => focusChat()),
    vscode.commands.registerCommand("cursorAgent.newSession", () => controller.newSession()),
    vscode.commands.registerCommand("cursorAgent.resumeSession", () => controller.pickSession()),
    vscode.commands.registerCommand("cursorAgent.attachSelection", () => attachSelection()),
    vscode.commands.registerCommand("cursorAgent.attachFile", (uri?: vscode.Uri) => attachFile(uri)),
    vscode.commands.registerCommand("cursorAgent.attachDiagnostics", () => attachDiagnostics()),
    vscode.commands.registerCommand("cursorAgent.cancel", () => controller.cancel()),
    vscode.commands.registerCommand("cursorAgent.openInEditor", async () => {
      panelManager.open();
      await controller.ensureReady();
    }),
    vscode.commands.registerCommand("cursorAgent.openTerminal", () => terminals.open()),
    vscode.commands.registerCommand("cursorAgent.checkCli", () => checkCli(true)),
    vscode.commands.registerCommand("cursorAgent.showLog", () => log.show(true)),
    vscode.commands.registerCommand("cursorAgent.openSettings", () =>
      vscode.commands.executeCommand("workbench.action.openSettings", "@ext:znikot.cursor-agent"),
    ),
    vscode.commands.registerCommand("cursorAgent.clearPermissionGrants", () => controller.clearPermissionGrants()),
    vscode.commands.registerCommand("cursorAgent.buildPlan", async () => {
      const uri = vscode.window.activeTextEditor?.document.uri;
      if (!uri || !isCursorPlanUri(uri.fsPath)) {
        void vscode.window.showInformationMessage("Cursor Agent: open a .plan.md file first.");
        return;
      }
      await executeBuildPlan(controller, uri);
    }),
    vscode.commands.registerCommand("cursorAgent.newPlan", () => controller.startNewPlan()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      for (const key of ["executable", "acpArgs", "env", "trustWorkspace"]) {
        if (event.affectsConfiguration(`cursorAgent.${key}`)) {
          controller.resetConnection(`cursorAgent.${key} changed`);
          return;
        }
      }
      if (event.affectsConfiguration("cursorAgent.compactChat")) {
        controller.pushViewState();
      }
    }),
  );

  void vscode.commands.executeCommand("setContext", "cursorAgent.busy", false);
  log.info(`Cursor Agent activated (executable: ${getConfig().executable})`);
  controller.warmConnectionIfNeeded();
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => controller.warmConnectionIfNeeded()),
  );
  void checkCli(false);
}

export function deactivate(): void {
  // Everything is disposed through the extension context subscriptions.
}

/** Test hook: integration tests reset saved permission grants between scenarios. */
export function getChatControllerForTests(): ChatController {
  return controller;
}

async function focusChat(): Promise<void> {
  try {
    await vscode.commands.executeCommand(`${ChatViewProvider.viewId}.focus`);
  } catch {
    panelManager.open();
  }
}

async function attachSelection(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!controller.addSelectionFromEditor(editor)) {
    void vscode.window.showInformationMessage("Cursor Agent: select some code first.");
    return;
  }
  await focusChat();
}

async function attachFile(uri?: vscode.Uri): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!controller.addFile(uri, editor)) {
    void vscode.window.showInformationMessage("Cursor Agent: no file to attach.");
    return;
  }
  await focusChat();
}

async function attachDiagnostics(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  await controller.addDiagnostics(editor?.document.uri);
  await focusChat();
}

async function checkCli(notify: boolean): Promise<void> {
  const config = getConfig();
  const cwd = workspaceCwd() ?? process.cwd();
  try {
    const { stdout, stderr } = await execFileAsync(config.executable, ["--version"], { timeout: 10_000, cwd });
    const version = parseVersion(`${stdout}\n${stderr}`) ?? stdout.trim();
    log.info(`cursor-agent ${version} found at ${config.executable}`);
    if (notify) {
      const choice = await vscode.window.showInformationMessage(
        `cursor-agent ${version} is available. Chat: ${formatCommandLine(config.executable, config.acpArgs)}`,
        "Open Chat",
      );
      if (choice === "Open Chat") {
        await focusChat();
      }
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
