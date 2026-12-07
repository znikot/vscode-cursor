import * as vscode from "vscode";
import type { HostMessage, WebviewMessage } from "../chat/protocol.ts";
import type { ChatController } from "../chat/controller.ts";

function nonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let value = "";
  for (let i = 0; i < 32; i += 1) {
    value += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return value;
}

export function renderChatHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview.js"));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview.css"));
  const fontUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "codicon.ttf"));
  const cspNonce = nonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${cspNonce}'; font-src ${webview.cspSource};" />
  <link rel="stylesheet" href="${styleUri}" />
  <style>
    @font-face {
      font-family: "codicon";
      font-display: block;
      src: url("${fontUri}") format("truetype");
    }
  </style>
  <title>Cursor Agent</title>
</head>
<body>
  <div id="app">
    <header>
      <div id="title">Cursor Agent</div>
      <div class="header-actions">
        <button class="ghost" id="sessionsButton" title="Sessions" aria-label="Sessions"><span class="codicon codicon-history"></span></button>
        <button class="ghost" id="newButton" title="New Session" aria-label="New Session"><span class="codicon codicon-add"></span></button>
        <button class="ghost" id="settingsButton" title="Settings" aria-label="Settings"><span class="codicon codicon-gear"></span></button>
      </div>
      <div id="sessionMenu" class="menu hidden"></div>
    </header>
    <div id="banner" class="banner hidden"></div>
    <main id="transcript" role="log" aria-live="polite"></main>
    <div id="contexts" class="hidden"></div>
    <footer class="composer">
      <div class="composer-box">
        <textarea id="input" rows="1" placeholder="Ask Cursor… (Enter to send, Shift+Enter for a new line)" aria-label="Message"></textarea>
        <div class="composer-row">
          <select id="mode" aria-label="Mode" title="Mode"></select>
          <select id="model" aria-label="Model" title="Model"></select>
          <button class="ghost hidden toggle" id="fast" title="Fast mode" aria-label="Fast mode">Fast</button>
          <button class="ghost" id="attach" title="Attach context" aria-label="Attach context"><span class="codicon codicon-attach"></span></button>
          <button class="ghost hidden" id="stop" title="Stop" aria-label="Stop"><span class="codicon codicon-debug-stop"></span></button>
          <button class="ghost" id="send" title="Send" aria-label="Send"><span class="codicon codicon-send"></span></button>
        </div>
      </div>
    </footer>
  </div>
  <script nonce="${cspNonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function wire(
  webview: vscode.Webview,
  controller: ChatController,
): { dispose(): void } {
  const subscription = controller.addSink((message: HostMessage) => {
    return webview.postMessage(message);
  });
  const onMessage = webview.onDidReceiveMessage((message: WebviewMessage) => {
    controller.handleWebviewMessage(message);
  });
  return {
    dispose() {
      subscription.dispose();
      onMessage.dispose();
    },
  };
}

/** Sidebar view. */
export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "cursorAgent.chat";

  private readonly controller: ChatController;
  private readonly extensionUri: vscode.Uri;

  constructor(controller: ChatController, extensionUri: vscode.Uri) {
    this.controller = controller;
    this.extensionUri = extensionUri;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist"), vscode.Uri.joinPath(this.extensionUri, "media")],
    };
    view.webview.html = renderChatHtml(view.webview, this.extensionUri);
    const wiring = wire(view.webview, this.controller);
    view.onDidDispose(() => wiring.dispose());
  }
}

/** Editor tab variant of the same chat, sharing one controller/session. */
export class ChatPanelManager implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private wiring: { dispose(): void } | undefined;

  private readonly controller: ChatController;
  private readonly extensionUri: vscode.Uri;

  constructor(controller: ChatController, extensionUri: vscode.Uri) {
    this.controller = controller;
    this.extensionUri = extensionUri;
  }

  open(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "cursorAgent.chatPanel",
      "Cursor Agent",
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
        ],
      },
    );
    this.panel = panel;
    panel.webview.html = renderChatHtml(panel.webview, this.extensionUri);
    this.wiring = wire(panel.webview, this.controller);
    panel.onDidDispose(() => {
      this.wiring?.dispose();
      this.wiring = undefined;
      this.panel = undefined;
    });
  }

  dispose(): void {
    this.wiring?.dispose();
    this.panel?.dispose();
  }
}
