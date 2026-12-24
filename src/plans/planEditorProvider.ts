import * as vscode from "vscode";
import * as path from "node:path";
import {
  parsePlanFile,
  planHasPendingBuildWork,
  serializePlanFile,
  type PlanDocument,
  type PlanTodo,
} from "./planFileFormat.ts";
import { executeBuildPlan } from "./buildPlan.ts";
import type { ChatController } from "../chat/controller.ts";
import { PLAN_EDITOR_VIEW_TYPE } from "./openPlan.ts";

type PlanEditorInboundMessage =
  | { type: "ready" }
  | { type: "save"; doc: PlanDocument }
  | { type: "build" }
  | { type: "toggleEditMode"; enabled: boolean };

export class PlanEditorProvider implements vscode.CustomTextEditorProvider {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly getController: () => ChatController,
  ) {}

  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    const uri = document.uri;
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist"), vscode.Uri.joinPath(this.extensionUri, "media")],
    };
    webviewPanel.webview.html = this.html(webviewPanel.webview);
    webviewPanel.iconPath = {
      light: vscode.Uri.joinPath(this.extensionUri, "media", "plan-light.svg"),
      dark: vscode.Uri.joinPath(this.extensionUri, "media", "plan-dark.svg"),
    };

    const controller = () => this.getController();

    const postBuildBusy = (): void => {
      void webviewPanel.webview.postMessage({
        type: "buildBusy",
        busy: controller().isPlanBuildBusy(uri),
      });
    };

    const postDoc = (): void => {
      const parsed = parsePlanFile(document.getText(), path.basename(uri.fsPath).replace(/\.plan\.md$/u, ""));
      void webviewPanel.webview.postMessage({ type: "document", doc: parsed, uri: uri.toString() });
      postBuildBusy();
    };

    const changeSubscription = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() === uri.toString()) {
        postDoc();
      }
    });

    webviewPanel.webview.onDidReceiveMessage(async (message: PlanEditorInboundMessage) => {
      if (message.type === "ready") {
        postDoc();
        return;
      }
      if (message.type === "save") {
        const text = serializePlanFile(message.doc);
        const edit = new vscode.WorkspaceEdit();
        const end = document.positionAt(document.getText().length);
        edit.replace(uri, new vscode.Range(new vscode.Position(0, 0), end), text);
        await vscode.workspace.applyEdit(edit);
        await document.save();
        return;
      }
      if (message.type === "build") {
        const parsed = parsePlanFile(document.getText(), path.basename(uri.fsPath).replace(/\.plan\.md$/u, ""));
        if (!planHasPendingBuildWork(parsed.todos)) {
          return;
        }
        if (controller().isPlanBuildBusy(uri)) {
          return;
        }
        await executeBuildPlan(controller(), uri);
      }
    });

    const buildBusySubscription = controller().onPlanBuildStateChange(postBuildBusy);

    webviewPanel.onDidDispose(() => {
      changeSubscription.dispose();
      buildBusySubscription.dispose();
    });
  }

  private html(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "planEditor.js"));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "planEditor.css"));
    const katexStyleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "katex.min.css"));
    const fontUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "codicon.ttf"));
    const themeKind = vscode.window.activeColorTheme.kind;
    const bodyClass =
      themeKind === vscode.ColorThemeKind.Light
        ? "vscode-light"
        : themeKind === vscode.ColorThemeKind.HighContrast ||
            themeKind === vscode.ColorThemeKind.HighContrastLight
          ? "vscode-high-contrast"
          : "vscode-dark";
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-plan-editor'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:;`;
    return `<!DOCTYPE html>
<html lang="en" class="${bodyClass}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <link rel="stylesheet" href="${katexStyleUri}" />
  <link rel="stylesheet" href="${styleUri}" />
  <style>@font-face{font-family:codicon;font-display:block;src:url("${fontUri}") format("truetype");}</style>
  <title>Grok Build Plan</title>
</head>
<body class="${bodyClass}">
  <header class="plan-editor-toolbar">
    <h1 id="planTitle"></h1>
    <button type="button" id="buildBtn" class="primary">构建</button>
  </header>
  <section class="plan-editor-todos" id="todosRoot"></section>
  <section class="plan-editor-body" id="bodyRoot"></section>
  <script nonce="plan-editor" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

export function registerPlanEditor(context: vscode.ExtensionContext, getController: () => ChatController): void {
  const provider = new PlanEditorProvider(context.extensionUri, getController);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(PLAN_EDITOR_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
  );
}

export type { PlanTodo, PlanDocument };