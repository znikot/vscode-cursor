import { marked } from "marked";
import DOMPurify from "dompurify";
import type { ChatItem, ContextChip } from "../chat/items.ts";
import type { HostMessage, SessionSummary, WebviewMessage } from "../chat/protocol.ts";

type VscodeApi = { postMessage(message: unknown): void; getState(): unknown; setState(state: unknown): void };
declare function acquireVsCodeApi(): VscodeApi;

const vscode = acquireVsCodeApi();
const post = (message: WebviewMessage): void => vscode.postMessage(message);

marked.setOptions({ gfm: true, breaks: true });

const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`missing element ${selector}`);
  }
  return element;
};

const transcript = $("#transcript");
const input = $<HTMLTextAreaElement>("#input");
const sendButton = $<HTMLButtonElement>("#send");
const stopButton = $<HTMLButtonElement>("#stop");
const attachButton = $<HTMLButtonElement>("#attach");
const titleElement = $("#title");
const modeSelect = $<HTMLSelectElement>("#mode");
const modelSelect = $<HTMLSelectElement>("#model");
const fastButton = $<HTMLButtonElement>("#fast");
const sessionMenu = $("#sessionMenu");
const contextsElement = $("#contexts");
const banner = $("#banner");

const itemElements = new Map<string, HTMLElement>();
const itemData = new Map<string, ChatItem>();
let session: SessionSummary | undefined;
let contexts: ContextChip[] = [];
/** Caret position of the `@` that opened the file picker. */
let mentionStart: number | undefined;

/* ------------------------------- helpers -------------------------------- */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function icon(name: string, extra = ""): string {
  return `<span class="codicon codicon-${escapeHtml(name)}${extra}" aria-hidden="true"></span>`;
}

/**
 * Turn `@path/to/file.ts:12-20` mentions into links that open the file in the
 * editor. Code spans/fences are left untouched.
 */
export function linkifyMentions(text: string): string {
  const segments = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return segments
    .map((segment) => {
      if (segment.startsWith("`")) {
        return segment;
      }
      return segment.replace(
        /(^|[\s(<])@([A-Za-z0-9_.\-/\\]+\.[A-Za-z0-9]+)(?::(\d+)(?:-(\d+))?)?/g,
        (_match, prefix: string, file: string, line?: string, endLine?: string) => {
          const label = `@${file}${line ? `:${line}${endLine ? `-${endLine}` : ""}` : ""}`;
          const params = new URLSearchParams({ file });
          if (line) {
            params.set("line", line);
          }
          if (endLine) {
            params.set("endLine", endLine);
          }
          return `${prefix}[${label}](#file=${params.toString()})`;
        },
      );
    })
    .join("");
}

function renderMarkdown(text: string): string {
  const html = marked.parse(linkifyMentions(text), { async: false }) as string;
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ["style", "script", "iframe", "form", "input", "button"],
    FORBID_ATTR: ["style", "onerror", "onload"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  });
}

const TOOL_ICONS: Record<string, string> = {
  read: "book",
  edit: "edit",
  delete: "clear-all",
  move: "arrow-right",
  search: "search",
  execute: "terminal",
  think: "lightbulb",
  fetch: "rss",
  switch_mode: "sync",
  other: "circle-filled",
};

function toolIcon(kind: string, status: string): string {
  if (status === "in_progress" || status === "pending") {
    return `<span class="spinner" aria-label="running"></span>`;
  }
  if (status === "failed") {
    return icon("error", " failed");
  }
  return icon(TOOL_ICONS[kind] ?? "circle-filled", " done");
}

function statusLabel(status: string): string {
  switch (status) {
    case "pending":
      return "queued";
    case "in_progress":
      return "running";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    default:
      return status;
  }
}

function basename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join("/");
}

/* ------------------------------- rendering ------------------------------- */

function renderItem(item: ChatItem): HTMLElement {
  const element = document.createElement("div");
  element.className = `item item-${item.kind}`;
  element.dataset.id = item.id;

  switch (item.kind) {
    case "user": {
      element.innerHTML = `
        <div class="bubble">
          ${item.contexts.length > 0 ? `<div class="msg-contexts">${item.contexts
            .map((context) => `<span class="chip">${escapeHtml(context.label)}</span>`)
            .join("")}</div>` : ""}
          <div class="user-text">${escapeHtml(item.text)}</div>
        </div>`;
      break;
    }
    case "assistant": {
      element.innerHTML = `
        <div class="author">${icon("sparkle")}<span>Cursor</span></div>
        <div class="md"></div>`;
      updateAssistant(element, item);
      break;
    }
    case "thinking": {
      element.innerHTML = `
        <details class="thinking"${item.streaming ? " open" : ""}>
          <summary>${item.streaming ? "Thinking…" : "Thought"}</summary>
          <div class="thinking-text"></div>
        </details>`;
      updateThinking(element, item);
      break;
    }
    case "tool": {
      element.innerHTML = `<details class="tool"><summary>
          ${toolIcon(item.toolKind, item.status)}
          <span class="tool-title">${escapeHtml(item.title)}</span>
          <span class="badge ${item.status}">${statusLabel(item.status)}</span>
          <span class="tool-chevron"></span>
        </summary><div class="tool-body"></div></details>`;
      updateTool(element, item);
      break;
    }
    case "plan": {
      element.innerHTML = `
        <div class="plan">
          <div class="plan-title">Plan</div>
          <ul>${item.entries
            .map(
              (entry) =>
                `<li class="${entry.status}"><span class="plan-mark">${
                  entry.status === "completed" ? "✔" : entry.status === "in_progress" ? "◐" : "○"
                }</span>${escapeHtml(entry.content)}</li>`,
            )
            .join("")}</ul>
        </div>`;
      break;
    }
    case "notice": {
      element.innerHTML = `<div class="notice ${item.level}">${escapeHtml(item.text)}</div>`;
      break;
    }
    case "permission": {
      element.innerHTML = `
        <div class="permission">
          <div class="permission-title">${escapeHtml(item.title)}</div>
          ${item.detail ? `<pre class="permission-detail">${escapeHtml(item.detail)}</pre>` : ""}
          <div class="permission-actions">
            ${
              item.resolved
                ? `<span class="resolved">${escapeHtml(item.resolved.label)}</span>`
                : item.options
                    .map(
                      (option) =>
                        `<button class="perm-btn ${option.kind}" data-option="${escapeHtml(option.optionId)}">${escapeHtml(
                          option.name,
                        )}</button>`,
                    )
                    .join("")
            }
          </div>
        </div>`;
      break;
    }
  }

  return element;
}

function updateAssistant(element: HTMLElement, item: Extract<ChatItem, { kind: "assistant" }>): void {
  const body = element.querySelector<HTMLElement>(".md");
  if (body) {
    body.innerHTML = renderMarkdown(item.text);
    body.classList.toggle("streaming", item.streaming);
  }
}

function updateThinking(element: HTMLElement, item: Extract<ChatItem, { kind: "thinking" }>): void {
  const body = element.querySelector<HTMLElement>(".thinking-text");
  if (body) {
    body.textContent = item.text;
  }
  const details = element.querySelector<HTMLDetailsElement>("details.thinking");
  if (details && !item.streaming) {
    details.open = false;
    const summary = details.querySelector("summary");
    if (summary) {
      summary.textContent = "Thought";
    }
  }
}

function updateTool(element: HTMLElement, item: Extract<ChatItem, { kind: "tool" }>): void {
  const summary = element.querySelector<HTMLElement>("summary");
  if (summary) {
    summary.innerHTML = `
      ${toolIcon(item.toolKind, item.status)}
      <span class="tool-title">${escapeHtml(item.title)}</span>
      <span class="badge ${item.status}">${statusLabel(item.status)}</span>
      <span class="tool-chevron"></span>`;
  }
  const body = element.querySelector<HTMLElement>(".tool-body");
  if (!body) {
    return;
  }
  const parts: string[] = [];
  if (item.diffs.length > 0) {
    parts.push(
      `<div class="tool-section"><div class="tool-label">Changes</div>${item.diffs
        .map(
          (diff, index) => `
          <div class="diff-row">
            ${icon("diff")}
            <span class="diff-path">${escapeHtml(basename(diff.path))}</span>
            <button class="link-btn" data-diff="${index}">Review diff</button>
            <button class="link-btn" data-path="${escapeHtml(diff.path)}">Open file</button>
          </div>`,
        )
        .join("")}</div>`,
    );
  }
  if (item.locations.length > 0) {
    parts.push(
      `<div class="tool-section"><div class="tool-label">Files</div>${item.locations
        .map(
          (location) =>
            `<div class="diff-row">${icon("file")}<button class="link-btn" data-path="${escapeHtml(
              location.path,
            )}" data-line="${location.line ?? ""}">${escapeHtml(basename(location.path))}${
              location.line ? `:${location.line}` : ""
            }</button></div>`,
        )
        .join("")}</div>`,
    );
  }
  if (item.input) {
    parts.push(`<div class="tool-section"><div class="tool-label">Input</div><pre>${escapeHtml(item.input)}</pre></div>`);
  }
  if (item.output) {
    parts.push(`<div class="tool-section"><div class="tool-label">Output</div><pre>${escapeHtml(item.output)}</pre></div>`);
  }
  body.innerHTML = parts.join("");
}

/* --------------------------------- state --------------------------------- */

function setTranscript(items: ChatItem[]): void {
  itemElements.clear();
  itemData.clear();
  transcript.textContent = "";
  const fragment = document.createDocumentFragment();
  for (const item of items) {
    itemData.set(item.id, item);
    const element = renderItem(item);
    itemElements.set(item.id, element);
    fragment.appendChild(element);
  }
  transcript.appendChild(fragment);
  scrollToBottom();
}

function addItem(item: ChatItem): void {
  itemData.set(item.id, item);
  const element = renderItem(item);
  itemElements.set(item.id, element);
  transcript.appendChild(element);
  scrollToBottom();
}

function patchItem(id: string, patch: Partial<ChatItem>): void {
  const element = itemElements.get(id);
  const current = itemData.get(id);
  if (!element || !current) {
    return;
  }
  const merged = { ...current, ...patch } as ChatItem;
  itemData.set(id, merged);
  const replacement = renderItem(merged);
  element.replaceWith(replacement);
  itemElements.set(id, replacement);
  maybeScroll();
}

function isNearBottom(): boolean {
  return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 120;
}

let pendingScroll = false;
function scrollToBottom(): void {
  if (pendingScroll) {
    return;
  }
  pendingScroll = true;
  requestAnimationFrame(() => {
    pendingScroll = false;
    transcript.scrollTop = transcript.scrollHeight;
  });
}

function maybeScroll(): void {
  if (isNearBottom()) {
    scrollToBottom();
  }
}

function renderSession(next: SessionSummary): void {
  session = next;
  titleElement.textContent = next.title || "Cursor Agent";
  titleElement.title = next.sessionId ?? "not connected";
  renderSelect(modeSelect, next.modes.map((mode) => ({ value: mode.id, label: mode.name })), next.mode);
  renderSelect(
    modelSelect,
    next.models.map((model) => ({ value: model.modelId, label: model.name })),
    next.model,
  );
  modeSelect.disabled = next.modes.length === 0;
  modelSelect.disabled = next.models.length === 0;

  const fastSupported = next.fast !== undefined;
  fastButton.classList.toggle("hidden", !fastSupported);
  fastButton.classList.toggle("active", next.fast === true);
  fastButton.title = next.fast === true ? "Fast mode: on" : "Fast mode: off";
}

function renderSelect(
  select: HTMLSelectElement,
  options: { value: string; label: string }[],
  current: string,
): void {
  const signature = options.map((option) => option.value).join("\u0000");
  if (select.dataset.signature !== signature) {
    select.textContent = "";
    for (const option of options) {
      const element = document.createElement("option");
      element.value = option.value;
      element.textContent = option.label;
      select.appendChild(element);
    }
    select.dataset.signature = signature;
  }
  if (current) {
    select.value = current;
  }
}

function renderContexts(next: ContextChip[]): void {
  contexts = next;
  contextsElement.textContent = "";
  if (next.length === 0) {
    contextsElement.classList.add("hidden");
    return;
  }
  contextsElement.classList.remove("hidden");
  for (const chip of next) {
    const element = document.createElement("span");
    element.className = `chip ctx-chip kind-${chip.kind}`;
    element.title = chip.detail ?? chip.label;
    const chipIcon = chip.kind === "file" ? "file" : chip.kind === "diagnostics" ? "warning" : "edit";
    element.innerHTML = `${icon(chipIcon)}<span class="ctx-label">${escapeHtml(chip.label)}</span><button class="chip-remove" aria-label="Remove">${icon("close")}</button>`;
    element.querySelector(".ctx-label")?.addEventListener("click", () => {
      if (!chip.path) {
        return;
      }
      post({
        type: "openFile",
        path: chip.path,
        ...(chip.range ? { line: chip.range.start, endLine: chip.range.end } : {}),
      });
    });
    element.querySelector(".chip-remove")?.addEventListener("click", (event) => {
      event.stopPropagation();
      post({ type: "removeContext", id: chip.id });
      contexts = contexts.filter((entry) => entry.id !== chip.id);
      renderContexts(contexts);
    });
    contextsElement.appendChild(element);
  }
}

function setBusy(next: boolean): void {
  sendButton.classList.toggle("hidden", next);
  stopButton.classList.toggle("hidden", !next);
}

function hideBanner(): void {
  banner.classList.add("hidden");
  banner.className = "banner hidden";
  banner.textContent = "";
}

function showBanner(text: string | undefined, kind: "error" | "info" = "info"): void {
  if (!text) {
    hideBanner();
    return;
  }
  banner.classList.remove("hidden");
  banner.className = `banner ${kind}`;
  banner.textContent = text;
}

/** Error banner with recovery actions, mirroring the chat UI's error rows. */
function showError(text: string): void {
  banner.classList.remove("hidden");
  banner.className = "banner error";
  banner.innerHTML = `<span class="banner-text">${escapeHtml(text)}</span>
    <span class="banner-actions">
      <button class="link-btn" data-banner-action="retry">Retry</button>
      <button class="link-btn" data-banner-action="log">Show Log</button>
    </span>`;
}

banner.addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>("[data-banner-action]")?.dataset.bannerAction;
  if (action === "retry") {
    hideBanner();
    post({ type: "retry" });
  } else if (action === "log") {
    post({ type: "showLog" });
  }
});

function renderSessions(sessions: { sessionId: string; title: string; updatedAt?: string }[]): void {
  sessionMenu.textContent = "";
  const newRow = document.createElement("button");
  newRow.className = "menu-row";
  newRow.innerHTML = `${icon("add")} New session`;
  newRow.addEventListener("click", () => {
    post({ type: "newSession" });
    sessionMenu.classList.add("hidden");
  });
  sessionMenu.appendChild(newRow);

  if (sessions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "menu-empty";
    empty.textContent = "No saved sessions";
    sessionMenu.appendChild(empty);
    return;
  }
  const heading = document.createElement("div");
  heading.className = "menu-heading";
  heading.textContent = "Recent sessions";
  sessionMenu.appendChild(heading);
  for (const entry of sessions) {
    const row = document.createElement("button");
    row.className = "menu-row";
    if (session?.sessionId === entry.sessionId) {
      row.classList.add("current");
    }
    row.textContent = entry.title;
    row.title = entry.sessionId;
    row.addEventListener("click", () => {
      post({ type: "loadSession", sessionId: entry.sessionId });
      sessionMenu.classList.add("hidden");
    });
    sessionMenu.appendChild(row);
  }
}

/* -------------------------------- events --------------------------------- */

sendButton.addEventListener("click", () => {
  const text = input.value;
  if (text.trim().length === 0) {
    return;
  }
  post({ type: "send", text });
  input.value = "";
  resizeInput();
});

stopButton.addEventListener("click", () => post({ type: "cancel" }));
attachButton.addEventListener("click", () => post({ type: "attach" }));

input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendButton.click();
    return;
  }
  // `@` opens the workspace file picker; the chosen file is attached as context
  // and its mention is inserted at the caret.
  if (event.key === "@" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
    event.preventDefault();
    mentionStart = input.selectionStart;
    post({ type: "pickFile" });
  }
});

input.addEventListener("input", resizeInput);

function resizeInput(): void {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
}

modeSelect.addEventListener("change", () => post({ type: "setMode", modeId: modeSelect.value }));
modelSelect.addEventListener("change", () => post({ type: "setModel", modelId: modelSelect.value }));
fastButton.addEventListener("click", () => post({ type: "setFast", enabled: session?.fast !== true }));

$("#sessionsButton").addEventListener("click", () => {
  post({ type: "listSessions" });
  sessionMenu.classList.toggle("hidden");
});
$("#newButton").addEventListener("click", () => post({ type: "newSession" }));
$("#settingsButton").addEventListener("click", () => post({ type: "openSettings" }));

document.addEventListener("click", (event) => {
  if (!sessionMenu.contains(event.target as Node) && !$("#sessionsButton").contains(event.target as Node)) {
    sessionMenu.classList.add("hidden");
  }
});

transcript.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const diffButton = target.closest<HTMLElement>("[data-diff]");
  if (diffButton) {
    const item = diffButton.closest<HTMLElement>(".item-tool");
    if (item?.dataset.id && diffButton.dataset.diff) {
      post({ type: "openDiff", toolId: item.dataset.id, index: Number(diffButton.dataset.diff) });
    }
    return;
  }
  const fileButton = target.closest<HTMLElement>("[data-path]");
  if (fileButton?.dataset.path) {
    post({
      type: "openFile",
      path: fileButton.dataset.path,
      ...(fileButton.dataset.line ? { line: Number(fileButton.dataset.line) } : {}),
    });
    return;
  }
  const permButton = target.closest<HTMLElement>(".perm-btn[data-option]");
  if (permButton?.dataset.option) {
    const item = permButton.closest<HTMLElement>(".item-permission");
    if (item?.dataset.id) {
      post({ type: "permission", id: item.dataset.id, optionId: permButton.dataset.option });
    }
    return;
  }
  const anchor = target.closest<HTMLAnchorElement>("a[href]");
  if (anchor) {
    event.preventDefault();
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("#file=")) {
      const params = new URLSearchParams(href.slice("#file=".length));
      const file = params.get("file");
      if (file) {
        const line = params.get("line");
        const endLine = params.get("endLine");
        post({
          type: "openFile",
          path: file,
          ...(line ? { line: Number(line) } : {}),
          ...(endLine ? { endLine: Number(endLine) } : {}),
        });
      }
      return;
    }
    post({ type: "openLink", href: anchor.href });
  }
});

window.addEventListener("error", (event) => {
  post({ type: "webviewError", message: event.message, detail: String(event.error?.stack ?? "") });
});

window.addEventListener("unhandledrejection", (event) => {
  post({ type: "webviewError", message: String(event.reason), detail: "" });
});

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  try {
    handleHostMessage(event.data);
  } catch (error) {
    post({
      type: "webviewError",
      message: `failed to handle ${event.data?.type}: ${String(error)}`,
      detail: error instanceof Error ? (error.stack ?? "") : "",
    });
  }
});

function handleHostMessage(message: HostMessage): void {
  switch (message.type) {
    case "state": {
      const state = message.state;
      renderSession(state.session);
      renderContexts(state.contexts);
      setTranscript(state.items);
      setBusy(state.busy);
      renderSessions(state.sessions);
      if (state.error) {
        showError(state.error);
      } else if (state.connecting) {
        showBanner("Starting cursor-agent…");
      } else {
        hideBanner();
      }
      break;
    }
    case "session":
      renderSession(message.session);
      break;
    case "item.add":
      addItem(message.item);
      break;
    case "item.patch":
      patchItem(message.id, message.patch);
      break;
    case "item.delta": {
      const element = itemElements.get(message.id);
      const item = itemData.get(message.id);
      if (!element || !item) {
        break;
      }
      if (item.kind !== "assistant" && item.kind !== "thinking" && item.kind !== "user") {
        break;
      }
      item.text += message.text;
      if (item.kind === "assistant") {
        updateAssistant(element, item);
        maybeScroll();
      } else if (item.kind === "thinking") {
        updateThinking(element, item);
        maybeScroll();
      } else {
        const body = element.querySelector<HTMLElement>(".user-text");
        if (body) {
          body.textContent = item.text;
          maybeScroll();
        }
      }
      break;
    }
    case "busy":
      setBusy(message.busy);
      break;
    case "contexts":
      renderContexts(message.contexts);
      break;
    case "sessions":
      renderSessions(message.sessions);
      break;
    case "notice":
      if (message.level === "error") {
        showError(message.text);
      } else {
        showBanner(message.text, "info");
      }
      break;
    case "error":
      showError(message.text);
      break;
    case "cleared":
      setTranscript([]);
      break;
    case "insertText": {
      const start = mentionStart ?? input.selectionStart ?? input.value.length;
      mentionStart = undefined;
      const before = input.value.slice(0, start);
      const after = input.value.slice(start);
      input.value = `${before}${message.text}${after}`;
      const caret = start + message.text.length;
      input.setSelectionRange(caret, caret);
      input.focus();
      resizeInput();
      break;
    }
  }
}

post({ type: "ready" });
setBusy(false);
resizeInput();
input.focus();
