import * as vscode from "vscode";
import type { HostMessage, WebviewMessage } from "../chat/protocol.ts";
import type { ChatController } from "../chat/controller.ts";
import { fileIconThemeStyle, iconThemeResourceRoots } from "../fileIcons.ts";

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
  const katexStyleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "katex.min.css"));
  const fontUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "codicon.ttf"));
  const iconThemeCss = fileIconThemeStyle((uri) => webview.asWebviewUri(uri).toString());
  const cspNonce = nonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${cspNonce}'; font-src ${webview.cspSource};" />
  <link rel="stylesheet" href="${katexStyleUri}" />
  <link rel="stylesheet" href="${styleUri}" />
  <style>
    @font-face {
      font-family: "codicon";
      font-display: block;
      src: url("${fontUri}") format("truetype");
    }
    ${iconThemeCss}
  </style>
  <title>Grok Build</title>
</head>
<body>
  <div id="app">
    <header class="session-topbar" id="sessionTopbar">
      <div class="session-topbar-tabs" id="sessionTabsWrap">
        <div id="sessionTabs" class="session-tabs" role="tablist" aria-orientation="horizontal"></div>
        <button type="button" class="ghost session-topbar-scroll session-topbar-scroll-left" id="sessionTabsLeft" title="Scroll left" aria-label="Scroll sessions left"><span class="codicon codicon-chevron-left"></span></button>
        <button type="button" class="ghost session-topbar-scroll session-topbar-scroll-right" id="sessionTabsRight" title="Scroll right" aria-label="Scroll sessions right"><span class="codicon codicon-chevron-right"></span></button>
      </div>
      <div class="session-topbar-actions">
        <button class="ghost" id="plansButton" title="Plans" aria-label="Plans"><span class="codicon codicon-checklist" aria-hidden="true"></span></button>
        <button class="ghost" id="sessionsButton" title="Session history" aria-label="Session history"><span class="codicon codicon-history"></span></button>
        <button class="ghost" id="newButton" title="New session" aria-label="New session"><span class="codicon codicon-add"></span></button>
        <button class="ghost" id="settingsButton" title="Settings" aria-label="Settings"><span class="codicon codicon-gear"></span></button>
      </div>
      <div id="sessionMenu" class="menu hidden"></div>
      <div id="planMenu" class="menu plan-menu hidden" role="dialog" aria-label="计划">
        <div class="plan-menu-search-wrap">
          <span class="codicon codicon-search plan-menu-search-icon" aria-hidden="true"></span>
          <input
            type="search"
            id="planSearch"
            class="plan-menu-search"
            placeholder="搜索计划（文件名与正文）"
            aria-label="搜索计划"
            autocomplete="off"
          />
        </div>
        <div class="plan-menu-body" tabindex="0">
          <p id="planMenuHint" class="menu-empty hidden"></p>
          <div id="planMenuList"></div>
        </div>
      </div>
    </header>
    <div id="banner" class="banner hidden"></div>
    <div class="transcript-wrap">
      <div id="sessionLoader" class="session-loader hidden" aria-busy="false" aria-live="polite">
        <div class="session-loader-panel">
          <span class="session-loader-spinner codicon codicon-loading" aria-hidden="true"></span>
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
          <span class="session-home-watermark codicon codicon-sparkle" aria-hidden="true"></span>
          <p class="session-home-welcome">在编辑器中与 Grok Build 协作</p>
          <ul class="session-home-shortcuts" aria-label="使用提示">
            <li class="session-home-shortcut">
              <span class="session-home-shortcut-icon codicon codicon-file" aria-hidden="true"></span>
              <span class="session-home-shortcut-label">引用工作区文件</span>
              <span class="session-home-kbd" aria-hidden="true">@</span>
            </li>
            <li class="session-home-shortcut">
              <span class="session-home-shortcut-icon codicon codicon-book" aria-hidden="true"></span>
              <span class="session-home-shortcut-label">斜杠命令</span>
              <span class="session-home-kbd" aria-hidden="true">/</span>
            </li>
            <li class="session-home-shortcut">
              <span class="session-home-shortcut-icon codicon codicon-send" aria-hidden="true"></span>
              <span class="session-home-shortcut-label">发送消息</span>
              <span class="session-home-kbd-group" aria-hidden="true"><span class="session-home-kbd">Enter</span></span>
            </li>
            <li class="session-home-shortcut">
              <span class="session-home-shortcut-icon codicon codicon-ellipsis" aria-hidden="true"></span>
              <span class="session-home-shortcut-label">换行</span>
              <span class="session-home-kbd-group" aria-hidden="true"><span class="session-home-kbd">Shift</span><span class="session-home-kbd">Enter</span></span>
            </li>
          </ul>
          <button type="button" class="session-home-list-row session-home-settings" id="sessionHomeSettings">
            <span class="session-home-list-icon codicon codicon-gear" aria-hidden="true"></span>
            <span class="session-home-list-text">
              <span class="session-home-list-title">打开设置</span>
            </span>
            <span class="session-home-list-chevron codicon codicon-chevron-right" aria-hidden="true"></span>
          </button>
          <section class="session-home-usage-card" aria-labelledby="sessionHomeUsageHeading">
            <h2 id="sessionHomeUsageHeading" class="session-home-block-label">当前用量</h2>
            <div id="sessionHomeUsageBody" class="session-home-usage-body"></div>
          </section>
          <section class="session-home-history" aria-labelledby="sessionHomeRecentHeading">
            <h2 id="sessionHomeRecentHeading" class="session-home-block-label">历史会话</h2>
            <div id="sessionHomeRecentList" class="session-home-list" role="list"></div>
          </section>
        </div>
      </div>
      <main id="transcript" role="log" aria-live="polite"></main>
    </div>
    <footer class="composer">
      <div class="composer-box">
        <div id="contexts" class="composer-contexts hidden" aria-label="Attachments"></div>
        <div class="composer-body">
        <div class="composer-input-wrap">
          <div id="commandMenu" class="mention-menu command-menu hidden" role="listbox" aria-label="Slash commands"></div>
          <div id="mentionMenu" class="mention-menu hidden" role="listbox" aria-label="File mentions"></div>
          <div id="composerField" class="composer-field">
            <div
              id="input"
              class="composer-editable is-empty"
              contenteditable="true"
              role="textbox"
              aria-multiline="true"
              data-placeholder="Ask Grok Build… (/commands, @files — Enter to send, Shift+Enter for a new line)"
              aria-label="Message"
            ></div>
          </div>
        </div>
        <div class="composer-user-nav" aria-label="Transcript navigation">
          <button type="button" class="ghost composer-user-nav-btn" id="transcriptTop" title="Scroll to top" aria-label="Scroll to top"><span class="composer-nav-stack" aria-hidden="true"><span class="composer-nav-rule"></span><span class="codicon codicon-chevron-up"></span></span></button>
          <button type="button" class="ghost composer-user-nav-btn" id="userMsgPrev" title="Previous user message" aria-label="Previous user message"><span class="codicon codicon-chevron-up"></span></button>
          <button type="button" class="ghost composer-user-nav-btn" id="userMsgNext" title="Next user message" aria-label="Next user message"><span class="codicon codicon-chevron-down"></span></button>
          <button type="button" class="ghost composer-user-nav-btn" id="transcriptBottom" title="Scroll to bottom" aria-label="Scroll to bottom"><span class="composer-nav-stack" aria-hidden="true"><span class="codicon codicon-chevron-down"></span><span class="composer-nav-rule"></span></span></button>
        </div>
        </div>
        <div class="composer-row">
          <div class="composer-picker">
            <button type="button" class="composer-picker-btn" id="modeButton" aria-label="Mode" aria-haspopup="listbox" aria-expanded="false" title="Mode"></button>
            <div id="modeMenu" class="menu composer-menu hidden" role="listbox" aria-label="Mode"></div>
          </div>
          <div class="composer-picker composer-picker-model">
            <button type="button" class="composer-picker-btn" id="modelButton" aria-label="Model" aria-haspopup="listbox" aria-expanded="false" title="Model"></button>
            <div id="modelMenu" class="menu composer-menu hidden" role="listbox" aria-label="Model"></div>
          </div>
          <button class="ghost hidden toggle" id="fast" title="Fast mode" aria-label="Fast mode">Fast</button>
          <span class="attach-wrap">
            <button class="ghost" id="attach" title="Attach context" aria-label="Attach context"><span class="codicon codicon-attach"></span></button>
            <div id="attachMenu" class="menu attach-menu hidden" role="menu" aria-label="Attach context"></div>
          </span>
          <button class="ghost hidden" id="stop" title="Stop" aria-label="Stop"><span class="codicon codicon-debug-stop"></span></button>
          <button class="ghost" id="send" title="Send" aria-label="Send"><span class="codicon codicon-send"></span></button>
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
  <div id="imagePreview" class="image-preview hidden" role="dialog" aria-modal="true" aria-label="Image preview">
    <button type="button" class="ghost image-preview-close" id="imagePreviewClose" title="Close (Esc)" aria-label="Close preview"><span class="codicon codicon-close"></span></button>
    <div class="image-preview-stage" id="imagePreviewStage">
      <img id="imagePreviewImg" alt="" draggable="false" />
    </div>
    <div class="image-preview-toolbar" role="toolbar" aria-label="Zoom">
      <button type="button" class="ghost" id="imagePreviewZoomOut" title="Zoom out" aria-label="Zoom out"><span class="codicon codicon-zoom-out"></span></button>
      <span class="image-preview-zoom-label" id="imagePreviewZoomLabel">100%</span>
      <button type="button" class="ghost" id="imagePreviewZoomIn" title="Zoom in" aria-label="Zoom in"><span class="codicon codicon-zoom-in"></span></button>
      <span class="image-preview-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="ghost image-preview-toolbar-text" id="imagePreviewFit" title="Fit to view">Fit</button>
      <button type="button" class="ghost image-preview-toolbar-text" id="imagePreviewActual" title="Actual size">100%</button>
    </div>
  </div>
  <script nonce="${cspNonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function chatResourceRoots(extensionUri: vscode.Uri, webview: vscode.Webview): vscode.Uri[] {
  const roots = [
    vscode.Uri.joinPath(extensionUri, "dist"),
    vscode.Uri.joinPath(extensionUri, "media"),
    ...iconThemeResourceRoots((uri) => webview.asWebviewUri(uri).toString()),
  ];
  const seen = new Set<string>();
  return roots.filter((uri) => {
    const key = uri.toString();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function wire(
  webview: vscode.Webview,
  controller: ChatController,
): { dispose(): void } {
  controller.setWebviewUriMapper((uri) => webview.asWebviewUri(uri).toString());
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
      localResourceRoots: chatResourceRoots(this.extensionUri, view.webview),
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
      "Grok Build",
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
    panel.webview.options = {
      ...panel.webview.options,
      localResourceRoots: chatResourceRoots(this.extensionUri, panel.webview),
    };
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
