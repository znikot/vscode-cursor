import { marked } from "marked";
import DOMPurify from "dompurify";
import type { ChatItem, ContextChip } from "../chat/items.ts";
import type {
  FileSearchEntry,
  HostMessage,
  SessionSummary,
  SessionUsage,
  SlashCommand,
  WebviewMessage,
} from "../chat/protocol.ts";
import { buildFileEditDiffPreview, type DiffPreviewRow } from "./fileEditDiff";
import { highlightCodeForPath } from "./highlight";
import {
  collapsibleToolOpen,
  fetchUrlFromInput,
  flatPathToolLabel,
  formatToolInputForDisplay,
  isFlatFetchTool,
  isFlatPathTool,
  pathToolFileRefs,
  showLocationsInToolSummary,
  showToolInputSection,
  showToolOutputSection,
  SUMMARY_LOCATION_LIMIT,
  toolSummaryHint,
} from "./toolPresentation";
import { thinkToolSummaryLabel, thinkingSummaryLabel, thoughtBlockOpen } from "./thinkingPresentation";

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
const modeButton = $<HTMLButtonElement>("#modeButton");
const modeMenu = $("#modeMenu");
const modelButton = $<HTMLButtonElement>("#modelButton");
const modelMenu = $("#modelMenu");
const fastButton = $<HTMLButtonElement>("#fast");
const sessionMenu = $("#sessionMenu");
const contextsElement = $("#contexts");
const banner = $("#banner");
const mentionMenu = $("#mentionMenu");
const commandMenu = $("#commandMenu");
const attachMenu = $("#attachMenu");
const usageWrap = $("#usageWrap");
const usageRingFill = document.querySelector<SVGCircleElement>("#usageRing .usage-ring-fill");
const usagePct = $("#usagePct");
const usageTip = $("#usageTip");
const USAGE_RING_LEN = 2 * Math.PI * 15;

const itemElements = new Map<string, HTMLElement>();
const itemData = new Map<string, ChatItem>();
let session: SessionSummary | undefined;
let contexts: ContextChip[] = [];
/** Caret position of the `@` that opened the file picker. */
let mentionStart: number | undefined;
let mentionEnd = 0;
let mentionRequestId = 0;
let mentionResults: FileSearchEntry[] = [];
let mentionActiveIndex = 0;
let mentionSearchTimer: ReturnType<typeof setTimeout> | undefined;
let mentionBrowseDir = "";
let mentionBrowseParent: string | null = null;
let mentionBrowsing = false;
let slashCommands: SlashCommand[] = [];
let commandStart: number | undefined;
let compactChat = false;
let commandEnd = 0;
let commandResults: SlashCommand[] = [];
let commandActiveIndex = 0;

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

function renderFileIcon(entry: FileSearchEntry): string {
  if (entry.isDirectory) {
    return `<span class="mention-icon codicon codicon-folder" aria-hidden="true"></span>`;
  }
  const iconView = entry.icon;
  if (iconView?.url) {
    return `<span class="mention-icon"><img src="${escapeHtml(iconView.url)}" alt="" /></span>`;
  }
  if (iconView?.glyph) {
    const style = [
      `font-family:${escapeHtml(iconView.glyph.fontFamily)}`,
      iconView.glyph.color ? `color:${escapeHtml(iconView.glyph.color)}` : "",
    ]
      .filter(Boolean)
      .join(";");
    return `<span class="mention-icon glyph" style="${style}" aria-hidden="true">${escapeHtml(iconView.glyph.character)}</span>`;
  }
  return `<span class="mention-icon codicon codicon-file" aria-hidden="true"></span>`;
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

function setCompactChat(enabled: boolean): void {
  compactChat = enabled;
  document.body.classList.toggle("compact-chat", enabled);
}

function toolIcon(kind: string, status: string): string {
  if (compactChat && status === "completed") {
    return "";
  }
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

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}k`;
  }
  return String(Math.round(value));
}

function renderDiffPreviewRows(rows: DiffPreviewRow[], filePath: string): string {
  return rows
    .map((row) => {
      if (row.kind === "ellipsis") {
        return `<div class="diff-ellipsis" aria-hidden="true">…</div>`;
      }
      const prefix = row.kind === "add" ? "+" : row.kind === "del" ? "-" : " ";
      const lineClass = row.kind === "context" ? "ctx" : row.kind;
      const body =
        row.kind === "add" ? highlightCodeForPath(row.text, filePath) : escapeHtml(row.text);
      return `<div class="diff-line diff-${lineClass}"><span class="diff-prefix">${prefix}</span><span class="diff-body">${body}</span></div>`;
    })
    .join("");
}

function setUsagePctLabel(text: string): void {
  usagePct.textContent = text;
}

function renderUsageRing(usage: SessionUsage | undefined, connected: boolean): void {
  if ((!connected && !usage) || !usageRingFill) {
    usageWrap.classList.add("hidden");
    usageTip.classList.add("hidden");
    setUsagePctLabel("");
    return;
  }
  usageWrap.classList.remove("hidden");
  usageRingFill.style.strokeDasharray = String(USAGE_RING_LEN);
  if (!usage) {
    usageWrap.dataset.state = "unknown";
    usageWrap.dataset.level = "low";
    usageRingFill.style.strokeDashoffset = String(USAGE_RING_LEN * 0.85);
    setUsagePctLabel("…");
    const lines = [
      "用量暂不可用",
      "套餐用量需本机已登录 Cursor；会话上下文需 cursor-agent 通过 ACP 上报 usage_update。",
    ];
    usageTip.innerHTML = lines.map((line) => `<div>${escapeHtml(line)}</div>`).join("");
    usageWrap.title = lines.join("\n");
    return;
  }
  usageWrap.dataset.state = "ready";
  const ratio = Math.min(1, Math.max(0, usage.used / usage.size));
  const pct = Math.round(ratio * 100);
  usageRingFill.style.strokeDashoffset = String(USAGE_RING_LEN * (1 - ratio));
  usageWrap.dataset.level = pct >= 90 ? "high" : pct >= 70 ? "mid" : "low";
  setUsagePctLabel(usage.planUnlimited ? "∞" : `${pct}%`);

  const lines: string[] = [];
  if (usage.kind === "plan") {
    lines.push(usage.planUnlimited ? "套餐: 不限量" : `套餐用量: ${pct}%`);
    for (const pool of usage.planPools ?? []) {
      lines.push(`${pool.name}: ${Math.round(pool.percent)}%`);
    }
    if (!usage.planUnlimited && (usage.planPools?.length ?? 0) === 0) {
      lines.push(`本周期: ${pct}%`);
    }
  } else {
    const remaining = Math.max(0, usage.size - usage.used);
    lines.push(`上下文: ${pct}%`);
    lines.push(`${formatTokenCount(usage.used)} / ${formatTokenCount(usage.size)} tokens`);
    lines.push(`剩余 ${formatTokenCount(remaining)}`);
  }
  if (usage.cost) {
    lines.push(`会话费用: ${usage.cost.amount} ${usage.cost.currency}`);
  }
  usageTip.innerHTML = lines.map((line) => `<div>${escapeHtml(line)}</div>`).join("");
  usageWrap.title = lines.join("\n");
}

function isEditWithDiffs(item: Extract<ChatItem, { kind: "tool" }>): boolean {
  return item.toolKind === "edit" && item.diffs.length > 0;
}

function renderPathToolCard(item: Extract<ChatItem, { kind: "tool" }>): string {
  const refs = pathToolFileRefs(item);
  const statusBadge =
    item.status !== "completed"
      ? `<span class="badge ${escapeHtml(item.status)}">${escapeHtml(statusLabel(item.status))}</span>`
      : "";
  const files =
    refs.length > 0
      ? refs
          .map(
            (ref) =>
              `<button type="button" class="link-btn tool-file-link" data-path="${escapeHtml(ref.path)}"${
                ref.line ? ` data-line="${ref.line}"` : ""
              }>${escapeHtml(basename(ref.path))}${ref.line ? `:${ref.line}` : ""}</button>`,
          )
          .join("")
      : `<span class="path-tool-fallback">${escapeHtml(item.title)}</span>`;
  return `<div class="path-tool-card" data-status="${escapeHtml(item.status)}">
    ${toolIcon(item.toolKind, item.status)}
    <span class="path-tool-label">${escapeHtml(flatPathToolLabel(item.toolKind))}</span>
    <span class="path-tool-files">${files}</span>
    ${statusBadge}
  </div>`;
}

function renderFetchToolCard(item: Extract<ChatItem, { kind: "tool" }>): string {
  const url = item.fetchUrl ?? fetchUrlFromInput(item.input);
  const statusBadge =
    item.status !== "completed"
      ? `<span class="badge ${escapeHtml(item.status)}">${escapeHtml(statusLabel(item.status))}</span>`
      : "";
  const target =
    url && (url.startsWith("http://") || url.startsWith("https://"))
      ? `<button type="button" class="link-btn fetch-url-link" data-href="${escapeHtml(url)}">${escapeHtml(
          url.length > 72 ? `${url.slice(0, 69)}…` : url,
        )}</button>`
      : `<span class="path-tool-fallback">${escapeHtml(item.title)}</span>`;
  return `<div class="path-tool-card" data-status="${escapeHtml(item.status)}">
    ${toolIcon("fetch", item.status)}
    <span class="path-tool-label">Fetch</span>
    <span class="path-tool-files">${target}</span>
    ${statusBadge}
  </div>`;
}

function renderToolLocationButton(location: { path: string; line?: number }): string {
  return `<button type="button" class="link-btn tool-file-link" data-path="${escapeHtml(location.path)}"${
    location.line ? ` data-line="${location.line}"` : ""
  }>${escapeHtml(basename(location.path))}${location.line ? `:${location.line}` : ""}</button>`;
}

function renderToolSummaryLocations(
  locations: { path: string; line?: number }[],
  limit = SUMMARY_LOCATION_LIMIT,
): string {
  if (locations.length === 0) {
    return "";
  }
  const shown = locations.slice(0, limit);
  const extra = locations.length - shown.length;
  return `<div class="tool-summary-locations">${shown.map((location) => renderToolLocationButton(location)).join("")}${
    extra > 0 ? `<span class="tool-summary-more">+${extra} more</span>` : ""
  }</div>`;
}

function renderCollapsibleToolSummary(item: Extract<ChatItem, { kind: "tool" }>): string {
  const hint = toolSummaryHint(item);
  const hintHtml = hint ? `<span class="tool-hint" title="${escapeHtml(hint)}">${escapeHtml(hint)}</span>` : "";
  const badge =
    item.status !== "completed"
      ? `<span class="badge ${escapeHtml(item.status)}">${escapeHtml(statusLabel(item.status))}</span>`
      : "";
  const locations = showLocationsInToolSummary(item) ? renderToolSummaryLocations(item.locations) : "";
  const focusOutput =
    item.toolKind === "execute" && item.terminalId
      ? `<button type="button" class="link-btn" data-terminal="${escapeHtml(item.terminalId)}">Focus output</button>`
      : "";
  return `<summary class="tool-summary">
    <span class="tool-summary-row">
      ${toolIcon(item.toolKind, item.status)}
      <span class="tool-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
      ${hintHtml}
      ${focusOutput}
      ${badge}
      <span class="tool-chevron" aria-hidden="true"></span>
    </span>
    ${locations}
  </summary>`;
}

function renderThoughtDetails(options: {
  streaming: boolean;
  label: string;
  bodyText: string;
  extraClass?: string;
}): string {
  const open = thoughtBlockOpen(options.streaming);
  const spinner = options.streaming ? `<span class="thinking-spinner" aria-hidden="true"></span>` : "";
  return `<details class="thinking${options.extraClass ? ` ${options.extraClass}` : ""}"${
    open ? " open" : ""
  } data-streaming="${options.streaming ? "true" : "false"}">
    <summary><span class="thinking-label">${escapeHtml(options.label)}</span>${spinner}</summary>
    <div class="thinking-text">${escapeHtml(options.bodyText)}</div>
  </details>`;
}

function updateThoughtDetails(
  element: HTMLElement,
  options: { streaming: boolean; label: string; bodyText: string },
): void {
  const body = element.querySelector<HTMLElement>(".thinking-text");
  if (body) {
    body.textContent = options.bodyText;
  }
  const details = element.querySelector<HTMLDetailsElement>("details.thinking");
  if (!details) {
    return;
  }
  const nextStreaming = options.streaming ? "true" : "false";
  const streamingChanged = details.dataset.streaming !== nextStreaming;
  if (streamingChanged) {
    details.open = thoughtBlockOpen(options.streaming);
    details.dataset.streaming = nextStreaming;
  }
  const label = details.querySelector<HTMLElement>(".thinking-label");
  if (label && label.textContent !== options.label) {
    label.textContent = options.label;
  }
  if (streamingChanged) {
    let spinner = details.querySelector<HTMLElement>(".thinking-spinner");
    if (options.streaming) {
      if (!spinner) {
        spinner = document.createElement("span");
        spinner.className = "thinking-spinner";
        spinner.setAttribute("aria-hidden", "true");
        details.querySelector("summary")?.appendChild(spinner);
      }
    } else {
      spinner?.remove();
    }
  }
}

function renderThinkToolBlock(item: Extract<ChatItem, { kind: "tool" }>): string {
  return renderThoughtDetails({
    streaming: item.status === "pending" || item.status === "in_progress",
    label: thinkToolSummaryLabel(item.status, item.at, item.completedAt),
    bodyText: item.output ?? "",
    extraClass: "thinking-tool",
  });
}

function renderCollapsibleToolBody(item: Extract<ChatItem, { kind: "tool" }>): string {
  const parts: string[] = [];
  if (item.toolKind === "think") {
    return "";
  } else {
    if (item.diffs.length > 0) {
      parts.push(item.diffs.map((diff, index) => renderFileEditCard(diff, index, item.status)).join(""));
    }
    if (item.locations.length > 0 && !showLocationsInToolSummary(item)) {
      parts.push(
        `<div class="tool-section"><div class="tool-label">Files</div><div class="tool-file-list">${item.locations
          .map((location) => renderToolLocationButton(location))
          .join("")}</div></div>`,
      );
    }
    if (showToolInputSection(item)) {
      const input = formatToolInputForDisplay(item) ?? item.input ?? "";
      parts.push(`<div class="tool-section"><div class="tool-label">Input</div><pre>${escapeHtml(input)}</pre></div>`);
    }
    if (showToolOutputSection(item)) {
      parts.push(`<div class="tool-section"><div class="tool-label">Output</div><pre>${escapeHtml(item.output!)}</pre></div>`);
    }
  }
  if (parts.length === 0) {
    parts.push(`<div class="tool-empty">No additional details</div>`);
  }
  return parts.join("");
}

function renderFileEditCard(
  diff: { path: string; oldText?: string; newText: string },
  index: number,
  status: string,
): string {
  const streaming = status === "pending" || status === "in_progress";
  const statusBadge =
    status !== "completed" ? `<span class="badge ${escapeHtml(status)}">${escapeHtml(statusLabel(status))}</span>` : "";
  if (streaming) {
    return `<div class="file-edit-card" data-status="${escapeHtml(status)}">
      <div class="file-edit-head">
        <span class="file-edit-icon">${icon("file")}</span>
        <button type="button" class="link-btn file-edit-path" title="${escapeHtml(diff.path)}" data-path="${escapeHtml(
          diff.path,
        )}">${escapeHtml(basename(diff.path))}</button>
        ${statusBadge}
        <button type="button" class="link-btn" data-diff="${index}">Review</button>
      </div>
      <pre class="file-edit-code"><div class="diff-preview diff-empty">Editing…</div></pre>
    </div>`;
  }
  const { add, del, rows, oversized, firstChangeLine } = buildFileEditDiffPreview(diff.oldText, diff.newText);
  const hidePreview = compactChat && status === "completed";
  const preview =
    hidePreview
      ? ""
      : rows.length > 0
        ? `<pre class="file-edit-code"><div class="diff-preview">${renderDiffPreviewRows(rows, diff.path)}</div></pre>`
        : `<pre class="file-edit-code"><div class="diff-preview diff-empty">No line changes</div></pre>`;
  const stats =
    oversized && add === 0 && del === 0
      ? `<span class="file-edit-stats stat-hint">large file</span>`
      : `<span class="file-edit-stats"><span class="stat-add">+${add}</span><span class="stat-del">-${del}</span></span>`;
  const lineAttr = firstChangeLine ? ` data-line="${firstChangeLine}"` : "";
  return `<div class="file-edit-card" data-status="${escapeHtml(status)}">
    <div class="file-edit-head">
      <span class="file-edit-icon">${icon("file")}</span>
      <button type="button" class="link-btn file-edit-path" title="${escapeHtml(diff.path)}" data-path="${escapeHtml(
        diff.path,
      )}"${lineAttr}>${escapeHtml(basename(diff.path))}</button>
      ${stats}
      ${statusBadge}
      <button type="button" class="link-btn" data-diff="${index}">Review</button>
    </div>
    ${preview}
  </div>`;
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
      element.innerHTML = renderThoughtDetails({
        streaming: item.streaming,
        label: thinkingSummaryLabel(item),
        bodyText: item.text,
      });
      updateThinking(element, item);
      break;
    }
    case "tool": {
      if (item.toolKind === "think") {
        element.classList.add("item-thought-tool");
        element.innerHTML = renderThinkToolBlock(item);
        updateThinkTool(element, item);
        break;
      }
      if (isEditWithDiffs(item)) {
        element.classList.add("item-tool-edit-flat");
        element.innerHTML = `<div class="tool-edit-flat"></div>`;
        updateTool(element, item);
        break;
      }
      if (isFlatPathTool(item.toolKind) || isFlatFetchTool(item.toolKind)) {
        element.classList.add("item-tool-path-flat");
        element.innerHTML = `<div class="path-tool-flat"></div>`;
        updateTool(element, item);
        break;
      }
      if (item.toolKind === "edit") {
        element.innerHTML = `<div class="tool-edit-pending">
          ${toolIcon(item.toolKind, item.status)}
          <span class="tool-title">${escapeHtml(item.title)}</span>
          <span class="badge ${item.status}">${statusLabel(item.status)}</span>
        </div>`;
        break;
      }
      element.innerHTML = `<details class="tool tool-${escapeHtml(item.toolKind)}"${
        collapsibleToolOpen(item.status) ? " open" : ""
      }>${renderCollapsibleToolSummary(item)}<div class="tool-body">${renderCollapsibleToolBody(item)}</div></details>`;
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
  updateThoughtDetails(element, {
    streaming: item.streaming,
    label: thinkingSummaryLabel(item),
    bodyText: item.text,
  });
  followItemScroll(element, { streaming: item.streaming });
}

function updateThinkTool(element: HTMLElement, item: Extract<ChatItem, { kind: "tool" }>): void {
  updateThoughtDetails(element, {
    streaming: item.status === "pending" || item.status === "in_progress",
    label: thinkToolSummaryLabel(item.status, item.at, item.completedAt),
    bodyText: item.output ?? "",
  });
  followItemScroll(element, {
    streaming: item.status === "pending" || item.status === "in_progress",
  });
}

function updateTool(element: HTMLElement, item: Extract<ChatItem, { kind: "tool" }>): void {
  const pathFlat = element.querySelector<HTMLElement>(".path-tool-flat");
  if (pathFlat) {
    pathFlat.innerHTML = isFlatFetchTool(item.toolKind) ? renderFetchToolCard(item) : renderPathToolCard(item);
    followItemScroll(element, { streaming: item.status === "in_progress" || item.status === "pending" });
    return;
  }
  const flat = element.querySelector<HTMLElement>(".tool-edit-flat");
  if (flat) {
    flat.innerHTML = item.diffs.map((diff, index) => renderFileEditCard(diff, index, item.status)).join("");
    followItemScroll(element, { streaming: item.status === "in_progress" || item.status === "pending" });
    return;
  }
  const pending = element.querySelector<HTMLElement>(".tool-edit-pending");
  if (pending) {
    pending.innerHTML = `
      ${toolIcon(item.toolKind, item.status)}
      <span class="tool-title">${escapeHtml(item.title)}</span>
      <span class="badge ${item.status}">${statusLabel(item.status)}</span>`;
    return;
  }
  const details = element.querySelector<HTMLDetailsElement>("details.tool");
  if (details) {
    details.open = collapsibleToolOpen(item.status);
    const summary = details.querySelector("summary");
    if (summary) {
      summary.outerHTML = renderCollapsibleToolSummary(item);
    }
    const body = details.querySelector<HTMLElement>(".tool-body");
    if (body) {
      body.innerHTML = renderCollapsibleToolBody(item);
    }
  }
  followItemScroll(element, { streaming: item.status === "in_progress" || item.status === "pending" });
}

/* --------------------------------- state --------------------------------- */

const pendingDeltaIds = new Set<string>();
let deltaFlushScheduled = false;

function scheduleDeltaRender(id: string): void {
  pendingDeltaIds.add(id);
  if (deltaFlushScheduled) {
    return;
  }
  deltaFlushScheduled = true;
  requestAnimationFrame(flushPendingDeltaRenders);
}

function flushPendingDeltaRenders(): void {
  deltaFlushScheduled = false;
  if (pendingDeltaIds.size === 0) {
    return;
  }
  const ids = [...pendingDeltaIds];
  pendingDeltaIds.clear();
  for (const id of ids) {
    const element = itemElements.get(id);
    const item = itemData.get(id);
    if (!element || !item) {
      continue;
    }
    if (item.kind === "assistant") {
      updateAssistant(element, item);
      followItemScroll(element, { streaming: item.streaming });
    } else if (item.kind === "thinking") {
      updateThinking(element, item);
    } else if (item.kind === "user") {
      const body = element.querySelector<HTMLElement>(".user-text");
      if (body) {
        body.textContent = item.text;
        followItemScroll(element);
      }
    }
  }
}

function setTranscript(items: ChatItem[]): void {
  pendingDeltaIds.clear();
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

function removeItem(id: string): void {
  pendingDeltaIds.delete(id);
  const element = itemElements.get(id);
  element?.remove();
  itemElements.delete(id);
  itemData.delete(id);
}

function patchItem(id: string, patch: Partial<ChatItem>): void {
  pendingDeltaIds.delete(id);
  const element = itemElements.get(id);
  const current = itemData.get(id);
  if (!element || !current) {
    return;
  }
  const merged = { ...current, ...patch } as ChatItem;
  itemData.set(id, merged);

  if (merged.kind === "assistant" && current.kind === "assistant") {
    updateAssistant(element, merged);
    followItemScroll(element, { streaming: merged.streaming });
    return;
  }
  if (merged.kind === "thinking" && current.kind === "thinking") {
    updateThinking(element, merged);
    return;
  }
  if (merged.kind === "tool" && current.kind === "tool") {
    if (current.toolKind === "think" && merged.toolKind === "think") {
      updateThinkTool(element, merged);
      return;
    }
    const wasFlat = isEditWithDiffs(current);
    const nowFlat = isEditWithDiffs(merged);
    if (wasFlat === nowFlat) {
      updateTool(element, merged);
      return;
    }
  }

  const replacement = renderItem(merged);
  element.replaceWith(replacement);
  itemElements.set(id, replacement);
  followItemScroll(replacement, {
    streaming:
      (merged.kind === "thinking" && merged.streaming) ||
      (merged.kind === "tool" && (merged.status === "in_progress" || merged.status === "pending")),
  });
}

function isNearBottom(): boolean {
  return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 120;
}

function isLastTranscriptItem(element: HTMLElement): boolean {
  return transcript.lastElementChild === element;
}

function scrollGrowthPanes(root: HTMLElement, force: boolean): void {
  for (const pane of root.querySelectorAll<HTMLElement>(".thinking-text, .file-edit-code")) {
    const nearEnd = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48;
    if (force || nearEnd) {
      pane.scrollTop = pane.scrollHeight;
    }
  }
}

/** Keep transcript and inner code/thinking panes pinned to the latest content while streaming. */
let pendingFollowScroll: { element: HTMLElement; streaming: boolean } | undefined;
function followItemScroll(element: HTMLElement, options: { streaming?: boolean } = {}): void {
  const streaming = options.streaming === true;
  if (pendingFollowScroll) {
    pendingFollowScroll.element = element;
    pendingFollowScroll.streaming = pendingFollowScroll.streaming || streaming;
    return;
  }
  pendingFollowScroll = { element, streaming };
  requestAnimationFrame(() => {
    const task = pendingFollowScroll;
    pendingFollowScroll = undefined;
    if (!task || !task.element.isConnected) {
      return;
    }
    const followTranscript = isNearBottom() || (task.streaming && isLastTranscriptItem(task.element));
    if (followTranscript) {
      transcript.scrollTop = transcript.scrollHeight;
    }
    scrollGrowthPanes(task.element, task.streaming || followTranscript);
  });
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
    const last = transcript.lastElementChild;
    if (last instanceof HTMLElement) {
      scrollGrowthPanes(last, true);
    }
  });
}


function renderSession(next: SessionSummary): void {
  session = next;
  titleElement.textContent = next.title || "Cursor Agent";
  titleElement.title = next.sessionId ?? "not connected";
  renderComposerPicker(
    modeButton,
    modeMenu,
    next.modes.map((mode) => ({ value: mode.id, label: mode.name })),
    next.mode,
    (modeId) => post({ type: "setMode", modeId }),
  );
  renderComposerPicker(
    modelButton,
    modelMenu,
    next.models.map((model) => ({ value: model.modelId, label: model.name })),
    next.model,
    (modelId) => post({ type: "setModel", modelId }),
  );

  const fastSupported = next.fastSupported === true || next.fast !== undefined;
  fastButton.classList.toggle("hidden", !fastSupported);
  renderUsageRing(next.usage, next.connected);
  fastButton.classList.toggle("active", next.fast === true);
  fastButton.title = next.fast === true ? "Fast mode: on" : "Fast mode: off";
  slashCommands = next.slashCommands ?? [];
}

function closeComposerPickers(): void {
  modeMenu.classList.add("hidden");
  modelMenu.classList.add("hidden");
  modeButton.setAttribute("aria-expanded", "false");
  modelButton.setAttribute("aria-expanded", "false");
}

function setComposerPickerLabel(button: HTMLButtonElement, label: string): void {
  button.innerHTML = `<span class="composer-picker-label">${escapeHtml(label)}</span>${icon("chevron-down", " composer-picker-chevron")}`;
}

function renderComposerPicker(
  button: HTMLButtonElement,
  menu: HTMLElement,
  options: { value: string; label: string }[],
  current: string,
  onSelect: (value: string) => void,
): void {
  const signature = options.map((option) => option.value).join("\u0000");
  const currentOption = options.find((option) => option.value === current);
  const label = currentOption?.label ?? (current || "—");
  button.dataset.value = current;
  button.disabled = options.length === 0;
  setComposerPickerLabel(button, label);
  button.title = label;

  if (menu.dataset.signature !== signature) {
    menu.textContent = "";
    for (const option of options) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "menu-row";
      row.setAttribute("role", "option");
      row.textContent = option.label;
      row.title = option.value;
      row.addEventListener("click", (event) => {
        event.stopPropagation();
        onSelect(option.value);
        closeComposerPickers();
      });
      menu.appendChild(row);
    }
    menu.dataset.signature = signature;
  }
  menu.querySelectorAll<HTMLButtonElement>(".menu-row").forEach((row) => {
    row.classList.toggle("current", row.title === current);
  });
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
    const thumb =
      chip.kind === "image" && chip.text && chip.mimeType
        ? `<img class="ctx-thumb" src="data:${chip.mimeType};base64,${chip.text}" alt="" />`
        : "";
    let body = "";
    if (chip.kind === "image") {
      body = chip.detail ? `<span class="ctx-meta">${escapeHtml(chip.detail)}</span>` : "";
    } else {
      const chipIcon =
        chip.kind === "file" ? "file" : chip.kind === "diagnostics" ? "warning" : "edit";
      const line = chip.detail ?? chip.label;
      body = `${icon(chipIcon)}<span class="ctx-label">${escapeHtml(line)}</span>`;
    }
    element.innerHTML = `${thumb}${body}<button class="chip-remove" aria-label="Remove">${icon("close")}</button>`;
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

function hideMentionMenu(): void {
  mentionMenu.classList.add("hidden");
  mentionStart = undefined;
  mentionResults = [];
  mentionActiveIndex = 0;
  mentionBrowseDir = "";
  mentionBrowseParent = null;
  mentionBrowsing = false;
}

function hideCommandMenu(): void {
  commandMenu.classList.add("hidden");
  commandStart = undefined;
  commandResults = [];
  commandActiveIndex = 0;
}

function commandQueryAtCaret(): { start: number; end: number; query: string } | undefined {
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const match = /(^|\n)\/([a-zA-Z0-9_-]*)$/.exec(before);
  if (!match) {
    return undefined;
  }
  const query = match[2] ?? "";
  const start = caret - query.length - 1;
  return { start, end: caret, query };
}

function scheduleComposerMenus(): void {
  const command = commandQueryAtCaret();
  if (command) {
    hideMentionMenu();
    hideAttachMenu();
    commandStart = command.start;
    commandEnd = command.end;
    const needle = command.query.toLowerCase();
    commandResults = slashCommands.filter((entry) => {
      if (!needle) {
        return true;
      }
      return entry.name.toLowerCase().includes(needle) || entry.description.toLowerCase().includes(needle);
    });
    commandActiveIndex = 0;
    renderCommandResults(commandResults);
    return;
  }
  hideCommandMenu();
  scheduleMentionSearch();
}

function renderCommandResults(commands: SlashCommand[]): void {
  commandMenu.textContent = "";
  if (commands.length === 0) {
    const empty = document.createElement("div");
    empty.className = "menu-empty";
    empty.textContent = slashCommands.length === 0 ? "No slash commands yet" : "No matching commands";
    commandMenu.appendChild(empty);
    commandMenu.classList.remove("hidden");
    return;
  }
  commands.forEach((entry, index) => {
    const row = document.createElement("button");
    row.className = `mention-row${index === commandActiveIndex ? " active" : ""}`;
    row.setAttribute("role", "option");
    row.innerHTML = `<span class="mention-icon codicon codicon-symbol-event" aria-hidden="true"></span><span class="mention-row-main"><span class="mention-label">/${escapeHtml(entry.name)}</span><span class="mention-desc">${escapeHtml(entry.description)}</span></span>`;
    row.addEventListener("mousedown", (event) => {
      event.preventDefault();
      pickCommand(entry);
    });
    commandMenu.appendChild(row);
  });
  commandMenu.classList.remove("hidden");
}

function pickCommand(entry: SlashCommand): void {
  const start = commandStart ?? 0;
  const end = commandEnd || input.selectionStart || input.value.length;
  hideCommandMenu();
  const replacement = `/${entry.name} `;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  input.value = `${before}${replacement}${after}`;
  const caret = start + replacement.length;
  input.setSelectionRange(caret, caret);
  input.focus();
  resizeInput();
}

function hideAttachMenu(): void {
  attachMenu.classList.add("hidden");
}

function renderAttachMenu(promptImages: boolean): void {
  attachMenu.textContent = "";
  const items: { label: string; icon: string; kind: "selection" | "file" | "diagnostics" | "image" }[] = [
    { label: "Selection", icon: "edit", kind: "selection" },
    { label: "Active file", icon: "file", kind: "file" },
    { label: "Diagnostics", icon: "warning", kind: "diagnostics" },
  ];
  if (promptImages) {
    items.push({ label: "Image…", icon: "sparkle", kind: "image" });
  }
  for (const item of items) {
    const row = document.createElement("button");
    row.className = "menu-row";
    row.setAttribute("role", "menuitem");
    row.innerHTML = `${icon(item.icon)} ${escapeHtml(item.label)}`;
    row.addEventListener("click", () => {
      post({ type: "attachKind", kind: item.kind });
      hideAttachMenu();
    });
    attachMenu.appendChild(row);
  }
}

attachButton.addEventListener("click", (event) => {
  event.stopPropagation();
  const open = attachMenu.classList.contains("hidden");
  hideMentionMenu();
  hideCommandMenu();
  if (open) {
    renderAttachMenu(session?.promptImages === true);
    attachMenu.classList.remove("hidden");
  } else {
    hideAttachMenu();
  }
});

function mentionQueryAtCaret(): { start: number; end: number; query: string } | undefined {
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const match = /(^|[\s(])@([^@\n]*)$/.exec(before);
  if (!match) {
    return undefined;
  }
  const query = match[2] ?? "";
  const start = caret - query.length - 1;
  return { start, end: caret, query };
}

function scheduleMentionSearch(): void {
  if (mentionSearchTimer) {
    clearTimeout(mentionSearchTimer);
  }
  mentionSearchTimer = setTimeout(() => {
    mentionSearchTimer = undefined;
    const mention = mentionQueryAtCaret();
    if (!mention) {
      hideMentionMenu();
      return;
    }
    mentionStart = mention.start;
    mentionEnd = mention.end;
    mentionRequestId += 1;
    const requestId = mentionRequestId;
    const query = mention.query.trim();
    if (query.length === 0) {
      mentionBrowsing = true;
      if (mentionBrowseDir === "" && mention.query.length === 0) {
        mentionBrowseDir = "";
      }
      post({ type: "browseFiles", directory: mentionBrowseDir, requestId });
    } else {
      mentionBrowsing = false;
      post({ type: "searchFiles", query, requestId });
    }
  }, 80);
}

function mentionRowLabel(file: FileSearchEntry, browsing: boolean): string {
  return browsing ? file.label : file.description;
}

function browseIntoMention(file: FileSearchEntry): void {
  const relative = file.description.replace(/\\/g, "/");
  mentionBrowseDir = relative;
  mentionRequestId += 1;
  post({ type: "browseFiles", directory: relative, requestId: mentionRequestId });
}

function renderMentionBreadcrumb(directory: string, parentDirectory: string | null): void {
  const crumb = document.createElement("div");
  crumb.className = "mention-breadcrumb";
  const up = document.createElement("button");
  up.type = "button";
  up.textContent = "…";
  up.title = "Up";
  up.disabled = parentDirectory === null && directory.length === 0;
  up.addEventListener("mousedown", (event) => {
    event.preventDefault();
    mentionBrowseDir = parentDirectory ?? "";
    mentionRequestId += 1;
    post({ type: "browseFiles", directory: mentionBrowseDir, requestId: mentionRequestId });
  });
  crumb.appendChild(up);
  const label = document.createElement("span");
  label.textContent = directory.length > 0 ? directory : "Workspace";
  crumb.appendChild(label);
  mentionMenu.appendChild(crumb);
}

function renderMentionResults(files: FileSearchEntry[], options?: { browse?: boolean; directory?: string; parentDirectory?: string | null }): void {
  mentionMenu.textContent = "";
  const browsing = options?.browse === true;
  if (browsing) {
    renderMentionBreadcrumb(options.directory ?? "", options.parentDirectory ?? null);
  }
  if (files.length === 0) {
    if (!browsing) {
      mentionMenu.classList.add("hidden");
      return;
    }
    const empty = document.createElement("div");
    empty.className = "menu-empty";
    empty.textContent = "Empty folder";
    mentionMenu.appendChild(empty);
    mentionMenu.classList.remove("hidden");
    return;
  }
  files.forEach((file, index) => {
    const row = document.createElement("button");
    row.className = `mention-row${index === mentionActiveIndex ? " active" : ""}`;
    row.setAttribute("role", "option");
    const line = mentionRowLabel(file, browsing);
    row.innerHTML = `${renderFileIcon(file)}<span class="mention-line" title="${escapeHtml(line)}">${escapeHtml(line)}</span>`;
    row.addEventListener("mouseenter", () => {
      mentionActiveIndex = index;
      syncMentionActiveRow();
    });
    row.addEventListener("mousedown", (event) => {
      event.preventDefault();
      if (file.isDirectory && browsing) {
        browseIntoMention(file);
        return;
      }
      pickMention(file);
    });
    mentionMenu.appendChild(row);
  });
  mentionMenu.classList.remove("hidden");
  syncMentionActiveRow();
}

function syncMentionActiveRow(): void {
  const rows = mentionMenu.querySelectorAll<HTMLButtonElement>(".mention-row");
  if (rows.length === 0) {
    return;
  }
  const index = Math.min(Math.max(mentionActiveIndex, 0), rows.length - 1);
  mentionActiveIndex = index;
  rows.forEach((row, i) => {
    row.classList.toggle("active", i === index);
  });
  rows[index]?.scrollIntoView({ block: "nearest" });
}

function pickMention(file: FileSearchEntry): void {
  const start = mentionStart ?? 0;
  const end = mentionEnd || input.selectionStart || input.value.length;
  hideMentionMenu();
  post({ type: "selectMention", path: file.path, start, end });
}

input.addEventListener("keydown", (event) => {
  const mentionOpen = !mentionMenu.classList.contains("hidden");
  const commandOpen = !commandMenu.classList.contains("hidden");
  const arrowKey = event.key === "ArrowDown" || event.key === "ArrowUp";

  if (mentionOpen && arrowKey && mentionResults.length > 0) {
    event.preventDefault();
    event.stopPropagation();
    mentionActiveIndex =
      event.key === "ArrowDown"
        ? (mentionActiveIndex + 1) % mentionResults.length
        : (mentionActiveIndex - 1 + mentionResults.length) % mentionResults.length;
    syncMentionActiveRow();
    return;
  }

  if (commandOpen && arrowKey) {
    event.preventDefault();
    if (commandResults.length === 0) {
      return;
    }
    commandActiveIndex =
      event.key === "ArrowDown"
        ? (commandActiveIndex + 1) % commandResults.length
        : (commandActiveIndex - 1 + commandResults.length) % commandResults.length;
    renderCommandResults(commandResults);
    return;
  }
  if (commandOpen && event.key === "Enter" && !event.shiftKey && commandResults.length > 0) {
    event.preventDefault();
    const entry = commandResults[commandActiveIndex];
    if (entry) {
      pickCommand(entry);
    }
    return;
  }
  if (commandOpen && event.key === "Escape") {
    event.preventDefault();
    hideCommandMenu();
    return;
  }
  if (mentionOpen && event.key === "Tab" && mentionResults.length > 0) {
    event.preventDefault();
    event.stopPropagation();
    const file = mentionResults[mentionActiveIndex];
    if (file?.isDirectory && mentionBrowsing) {
      browseIntoMention(file);
    } else if (file) {
      pickMention(file);
    }
    return;
  }
  if (mentionOpen && event.key === "Enter" && !event.shiftKey && mentionResults.length > 0) {
    event.preventDefault();
    const file = mentionResults[mentionActiveIndex];
    if (file?.isDirectory && mentionBrowsing) {
      browseIntoMention(file);
    } else if (file) {
      pickMention(file);
    }
    return;
  }
  if (mentionOpen && event.key === "Escape") {
    event.preventDefault();
    hideMentionMenu();
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendButton.click();
  }
});

input.addEventListener("input", () => {
  resizeInput();
  scheduleComposerMenus();
});

input.addEventListener("paste", (event) => {
  const items = event.clipboardData?.items;
  if (!items) {
    return;
  }
  for (const item of items) {
    if (!item.type.startsWith("image/")) {
      continue;
    }
    const file = item.getAsFile();
    if (!file) {
      continue;
    }
    event.preventDefault();
    void file.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (const byte of bytes) {
        binary += String.fromCharCode(byte);
      }
      post({ type: "attachImage", mimeType: file.type || item.type, data: btoa(binary) });
    });
    break;
  }
});

usageWrap.addEventListener("mouseenter", () => {
  if (!usageWrap.classList.contains("hidden")) {
    usageTip.classList.remove("hidden");
  }
});
usageWrap.addEventListener("mouseleave", () => usageTip.classList.add("hidden"));
usageWrap.addEventListener("focus", () => usageTip.classList.remove("hidden"));
usageWrap.addEventListener("blur", () => usageTip.classList.add("hidden"));

function resizeInput(): void {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
}

function toggleComposerPicker(menu: HTMLElement, button: HTMLButtonElement): void {
  const willOpen = menu.classList.contains("hidden");
  closeComposerPickers();
  hideAttachMenu();
  hideCommandMenu();
  if (willOpen) {
    menu.classList.remove("hidden");
    button.setAttribute("aria-expanded", "true");
  }
}

modeButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (modeButton.disabled) {
    return;
  }
  toggleComposerPicker(modeMenu, modeButton);
});
modelButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (modelButton.disabled) {
    return;
  }
  toggleComposerPicker(modelMenu, modelButton);
});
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
  if (
    !modeMenu.contains(event.target as Node) &&
    !modeButton.contains(event.target as Node) &&
    !modelMenu.contains(event.target as Node) &&
    !modelButton.contains(event.target as Node)
  ) {
    closeComposerPickers();
  }
  if (
    !attachMenu.contains(event.target as Node) &&
    !attachButton.contains(event.target as Node)
  ) {
    hideAttachMenu();
  }
});

transcript.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const diffButton = target.closest<HTMLElement>("[data-diff]");
  if (diffButton) {
    const item = diffButton.closest<HTMLElement>(".item[data-id]");
    if (item?.dataset.id && diffButton.dataset.diff !== undefined) {
      post({ type: "openDiff", toolId: item.dataset.id, index: Number(diffButton.dataset.diff) });
    }
    return;
  }
  const terminalButton = target.closest<HTMLElement>("[data-terminal]");
  if (terminalButton?.dataset.terminal) {
    post({ type: "openTerminalOutput", terminalId: terminalButton.dataset.terminal });
    return;
  }
  const hrefButton = target.closest<HTMLElement>("[data-href]");
  if (hrefButton?.dataset.href) {
    post({ type: "openLink", href: hrefButton.dataset.href });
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
      setCompactChat(state.compactChat ?? false);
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
    case "item.remove":
      removeItem(message.id);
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
      scheduleDeltaRender(message.id);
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
    case "replaceInputRange": {
      const before = input.value.slice(0, message.start);
      const after = input.value.slice(message.end);
      input.value = `${before}${message.text}${after}`;
      const caret = message.start + message.text.length;
      input.setSelectionRange(caret, caret);
      input.focus();
      resizeInput();
      break;
    }
    case "fileSearchResults": {
      if (message.requestId !== mentionRequestId) {
        break;
      }
      mentionBrowsing = false;
      mentionResults = message.files;
      mentionActiveIndex = 0;
      renderMentionResults(message.files);
      break;
    }
    case "fileBrowseResults": {
      if (message.requestId !== mentionRequestId) {
        break;
      }
      mentionBrowsing = true;
      mentionBrowseDir = message.directory;
      mentionBrowseParent = message.parentDirectory;
      mentionResults = message.files;
      mentionActiveIndex = 0;
      renderMentionResults(message.files, {
        browse: true,
        directory: message.directory,
        parentDirectory: message.parentDirectory,
      });
      break;
    }
  }
}

post({ type: "ready" });
setBusy(false);
resizeInput();
input.focus();
