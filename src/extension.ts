import * as vscode from "vscode";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { formatCommandLine } from "./agentArgs.ts";
import { ChatController } from "./chat/controller.ts";
import { getConfig, workspaceCwd } from "./config.ts";
import { ChatPanelManager, ChatViewProvider } from "./views/chatViews.ts";
import { AgentTerminalManager, registerTerminalProfile } from "./terminalSession.ts";
import { registerPlanEditor } from "./plans/planEditorProvider.ts";
import { executeBuildPlan } from "./plans/buildPlan.ts";
import { isRecognizedPlanUri } from "./plans/planFileFormat.ts";
import { backendLabel, missingCliHint } from "./agentBackend.ts";
import { resolveAgentLaunch } from "./agentLaunch.ts";
import { parseVersion } from "./agentArgs.ts";

const execFileAsync = promisify(execFile);

let log: vscode.LogOutputChannel;
let controller: ChatController;
let chatView: ChatViewProvider;
let panelManager: ChatPanelManager;
let terminals: AgentTerminalManager;

export function activate(context: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel("Grok Build", { log: true });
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
      vscode.commands.executeCommand("workbench.action.openSettings", "@ext:znikot.grok-build"),
    ),
    vscode.commands.registerCommand("cursorAgent.clearPermissionGrants", () => controller.clearPermissionGrants()),
    vscode.commands.registerCommand("cursorAgent.buildPlan", async () => {
      const uri = vscode.window.activeTextEditor?.document.uri;
      if (!uri || !isRecognizedPlanUri(uri.fsPath)) {
        void vscode.window.showInformationMessage("Grok Build: open a plan file first.");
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
  log.info(`Grok Build activated (executable: ${getConfig().executable})`);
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
    void vscode.window.showInformationMessage("Grok Build: select some code first.");
    return;
  }
  await focusChat();
}

async function attachFile(uri?: vscode.Uri): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!controller.addFile(uri, editor)) {
    void vscode.window.showInformationMessage("Grok Build: no file to attach.");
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
  const launch = await resolveAgentLaunch({
    executable: config.executable,
    acpArgs: config.acpArgs,
    trustWorkspace: config.trustWorkspace,
  });
  try {
    const { stdout, stderr } = await execFileAsync(launch.executable, ["--version"], { timeout: 10_000, cwd });
    const version = parseVersion(`${stdout}\n${stderr}`) ?? launch.version ?? stdout.trim();
    log.info(`${backendLabel(launch.backend)} ${version} found at ${launch.executable}`);
    if (notify) {
      const choice = await vscode.window.showInformationMessage(
        `${backendLabel(launch.backend)} ${version} is available. Chat: ${formatCommandLine(launch.executable, launch.args)}`,
        "Open Chat",
      );
      if (choice === "Open Chat") {
        await focusChat();
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error(`${backendLabel(launch.backend)} not runnable: ${message}`);
    if (notify) {
      const choice = await vscode.window.showErrorMessage(
        missingCliHint(launch.backend, launch.executable),
        "Install Instructions",
        "Open Settings",
      );
      if (choice === "Install Instructions") {
        const docs =
          launch.backend === "grok" ? "https://docs.x.ai/docs" : "https://cursor.com/docs/cli/overview";
        void vscode.env.openExternal(vscode.Uri.parse(docs));
      } else if (choice === "Open Settings") {
        void vscode.commands.executeCommand("workbench.action.openSettings", "cursorAgent.executable");
      }
    }
  }
}
