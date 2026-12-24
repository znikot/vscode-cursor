import type {
  ChatItem,
  ContextChip,
  ToolItem,
  UserItem,
  UserMessageAttachment,
  UserMessagePart,
} from "../chat/items.ts";
import { TRANSCRIPT_UI_CHUNK_THRESHOLD, TRANSCRIPT_UI_SCROLL_LOAD_PX } from "../chat/transcriptUiConstants.ts";
import type {
  FileSearchEntry,
  HostMessage,
  OpenSessionTab,
  SessionSummary,
  SessionUsage,
  SlashCommand,
  WebviewMessage,
} from "../chat/protocol.ts";
import { buildFileEditDiffPreview, type DiffPreviewRow } from "./fileEditDiff";
import { highlightCodeForPath } from "./highlight";
import {
  collapsibleToolOpen,
  executeToolCommandLine,
  fetchUrlFromInput,
  flatPathToolLabel,
  formatToolInputForDisplay,
  isFlatFetchTool,
  isFlatPathTool,
  isToolRunning,
  pathToolFileRefs,
  showLocationsInToolSummary,
  showToolInputSection,
  showToolOutputSection,
  SUMMARY_LOCATION_LIMIT,
  toolSummaryHint,
} from "./toolPresentation";
import { escapeHtml, icon, scrollIntoViewIfSupported } from "./domUtils.ts";
import { parseMarkdownFileLinkHref } from "./markdownFileLinks.ts";
import { openImagePreview } from "./imagePreview.ts";
import {
  clearAllAssistantMarkdownThrottles,
  clearAssistantMarkdownThrottle,
  renderAssistantMarkdown,
} from "./assistantMarkdown.ts";
import { planTodoStatusIconHtml } from "./planTodoStatus.ts";
import { createTranscriptAutoScroll } from "./transcriptScroll.ts";
import { thinkToolSummaryLabel, thinkingSummaryLabel, thoughtBlockOpen } from "./thinkingPresentation";
import {
  applyComposerHistory,
  applyMentionQueryText,
  clearComposer,
  commandQueryAtCaret,
  COMPOSER_TOKEN_CLASS,
  insertLineBreak,
  insertMentionToken,
  insertPlainText,
  isComposerRedoKey,
  isComposerUndoKey,
  mentionQueryAtCaret as composerMentionQuery,
  placeCaretAfter,
  replaceTextRange,
  resizeComposer,
  serializeComposer,
  serializeComposerLayout,
  syncComposerEmptyState,
} from "./composerEditor";

type VscodeApi = { postMessage(message: unknown): void; getState(): unknown; setState(state: unknown): void };
declare function acquireVsCodeApi(): VscodeApi;

const vscode = acquireVsCodeApi();
const post = (message: WebviewMessage): void => vscode.postMessage(message);

const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`missing element ${selector}`);
  }
  return element;
};

const transcript = $("#transcript");
const sessionHome = $("#sessionHome");
const planMenu = $("#planMenu");
const planMenuList = $("#planMenuList");
const planSearchInput = $<HTMLInputElement>("#planSearch");
const planMenuHint = $("#planMenuHint");
const plansButton = $<HTMLButtonElement>("#plansButton");
const sessionHomeUsageBody = $("#sessionHomeUsageBody");
const sessionHomeRecentList = $("#sessionHomeRecentList");
const composerFooter = $<HTMLElement>("footer.composer");
const transcriptAutoScroll = createTranscriptAutoScroll(transcript, TRANSCRIPT_UI_SCROLL_LOAD_PX);
const sessionLoader = $("#sessionLoader");
const sessionLoaderText = $("#sessionLoaderText");
const input = $<HTMLDivElement>("#input");
const sendButton = $<HTMLButtonElement>("#send");
const stopButton = $<HTMLButtonElement>("#stop");
const userMsgPrev = $<HTMLButtonElement>("#userMsgPrev");
const userMsgNext = $<HTMLButtonElement>("#userMsgNext");
const transcriptTop = $<HTMLButtonElement>("#transcriptTop");
const transcriptBottom = $<HTMLButtonElement>("#transcriptBottom");
const attachButton = $<HTMLButtonElement>("#attach");
const modeButton = $<HTMLButtonElement>("#modeButton");
const modeMenu = $("#modeMenu");
const modelButton = $<HTMLButtonElement>("#modelButton");
const modelMenu = $("#modelMenu");
const fastButton = $<HTMLButtonElement>("#fast");
const sessionMenu = $("#sessionMenu");
const sessionTopbar = $("#sessionTopbar");
const newButton = $<HTMLButtonElement>("#newButton");
const sessionHomeSettings = $<HTMLButtonElement>("#sessionHomeSettings");
const sessionTabsElement = $("#sessionTabs");
const sessionTabsLeft = $<HTMLButtonElement>("#sessionTabsLeft");
const sessionTabsRight = $<HTMLButtonElement>("#sessionTabsRight");
const contextsElement = $("#contexts");
const banner = $("#banner");
const mentionMenu = $("#mentionMenu");
const commandMenu = $("#commandMenu");
const attachMenu = $("#attachMenu");
const usageWrap = $("#usageWrap");

const itemElements = new Map<string, HTMLElement>();
const itemData = new Map<string, ChatItem>();
let session: SessionSummary | undefined;
/** Session id the transcript DOM was built for; guards stale `item.*` during tab switches. */
let transcriptSessionId: string | null = null;
let contexts: ContextChip[] = [];
/** DOM range of the active `@query`, set when the file picker opens. */
let pendingMentionRange: Range | undefined;
let mentionRequestId = 0;
let mentionResults: FileSearchEntry[] = [];
let mentionActiveIndex = 0;
let mentionSearchTimer: ReturnType<typeof setTimeout> | undefined;
let slashCommands: SlashCommand[] = [];
let compactChat = false;
let openTabs: OpenSessionTab[] = [];
let planCatalog: import("../chat/protocol.ts").PlanCatalogPayload = { recent: [] };
let planSearchResults: import("../chat/protocol.ts").PlanCatalogEntryView[] | undefined;
let planSearchRequestId = 0;
let planSearchDebounce: ReturnType<typeof setTimeout> | undefined;
const modeSwitchTimers = new Map<string, ReturnType<typeof setInterval>>();
let recentSessions: { sessionId: string; title: string; updatedAt?: string }[] = [];
let sessionTabTip: HTMLDivElement | undefined;
/** Active session whose composer is shown; draft text is kept per session id. */
let composerBoundSessionId: string | null | undefined;
const composerDraftBySession = new Map<string, string>();
const attachmentBarBySession = new Map<string, ContextChip[]>();
let hostConnecting = false;
let hostSessionLoading: string | undefined;
let commandResults: SlashCommand[] = [];
let commandActiveIndex = 0;
let userMessageNavIndex = -1;
let transcriptRenderGeneration = 0;

/* ------------------------------- helpers -------------------------------- */

/** Scroll the tab strip horizontally only — avoid `scrollIntoView` shifting the whole webview vertically. */
function scrollSessionTabIntoView(tab: HTMLElement | null): void {
  if (!tab) {
    return;
  }
  const container = sessionTabsElement;
  const tabLeft = tab.offsetLeft;
  const tabRight = tabLeft + tab.offsetWidth;
  const viewLeft = container.scrollLeft;
  const viewRight = viewLeft + container.clientWidth;
  if (tabLeft < viewLeft) {
    container.scrollLeft = tabLeft;
  } else if (tabRight > viewRight) {
    container.scrollLeft = tabRight - container.clientWidth;
  }
}

/** `scrollIntoView` on tabs can vertically scroll the webview root; keep the chrome pinned. */
function pinRootScrollTop(): void {
  window.scrollTo(0, 0);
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

function toolIcon(kind: string, status: ToolItem["status"]): string {
  if (compactChat && status === "completed") {
    return "";
  }
  if (isToolRunning(status)) {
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

function simplifyUsagePoolName(name: string): string {
  return name.replace(/\s*模型\s*$/u, "").trim() || name;
}

function formatPlanPoolsLine(pools: { name: string; percent: number }[]): string {
  return pools.map((pool) => `${simplifyUsagePoolName(pool.name)}: ${Math.round(pool.percent)}%`).join("  ");
}

function usageDetailLines(usage: SessionUsage | undefined): string[] {
  if (!usage) {
    return [
      "用量暂不可用",
      "套餐用量需本机已登录当前 CLI；会话上下文需智能体通过 ACP 上报用量。",
    ];
  }
  const ratio = Math.min(1, Math.max(0, usage.used / usage.size));
  const pct = Math.round(ratio * 100);
  const lines: string[] = [];
  if (usage.kind === "plan") {
    lines.push(usage.planUnlimited ? "套餐: 不限量" : `套餐用量: ${pct}%`);
    const pools = usage.planPools ?? [];
    if (pools.length > 0) {
      lines.push(formatPlanPoolsLine(pools));
    } else if (!usage.planUnlimited) {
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
  return lines;
}

function usageHeadline(usage: SessionUsage | undefined): string {
  if (!usage) {
    return "—";
  }
  if (usage.planUnlimited) {
    return "∞";
  }
  const pct = Math.round((usage.used / usage.size) * 100);
  return `${pct}%`;
}

/** Color of a usage progress bar, using the same percentage quarters as the usage ring. */
// AI-assisted: map usage percentage quarters to green, blue, yellow, and red
function usageRingLevel(percent: number, unlimited = false): "green" | "blue" | "yellow" | "red" {
  if (unlimited) {
    return "green";
  }
  const pct = Math.round(Math.min(100, Math.max(0, percent)));
  if (pct <= 25) {
    return "green";
  }
  if (pct <= 50) {
    return "blue";
  }
  if (pct <= 75) {
    return "yellow";
  }
  return "red";
}

type ComposerUsageMetric = {
  percent?: number;
  unlimited?: boolean;
};

function findPlanPoolPercent(
  pools: { name: string; percent: number }[] | undefined,
  match: (name: string) => boolean,
): number | undefined {
  const pool = pools?.find((item) => match(item.name.replace(/\s+/gu, "")));
  return pool && Number.isFinite(pool.percent) ? pool.percent : undefined;
}

// AI-assisted: show plan usage, Cursor models, and other models as label rows with one total usage bar
function composerUsageMetrics(usage: SessionUsage | undefined): Record<"plan" | "cursor" | "other", ComposerUsageMetric> {
  if (!usage || usage.kind !== "plan") {
    return { plan: {}, cursor: {}, other: {} };
  }
  const planPercent = usage.size > 0 ? (usage.used / usage.size) * 100 : undefined;
  const cursorPercent = findPlanPoolPercent(usage.planPools, (name) => /cursor/i.test(name));
  const otherPercent = findPlanPoolPercent(usage.planPools, (name) => /其他|其它|other/i.test(name));
  return {
    plan: usage.planUnlimited ? { unlimited: true, percent: 0 } : { percent: planPercent },
    cursor: { percent: cursorPercent },
    other: { percent: otherPercent },
  };
}

function renderUsageRing(usage: SessionUsage | undefined, connected: boolean): void {
  if (!connected && !usage) {
    usageWrap.classList.add("hidden");
    return;
  }
  usageWrap.classList.remove("hidden");
  usageWrap.dataset.state = usage && usage.kind === "plan" ? "ready" : "unknown";
  const metrics = composerUsageMetrics(usage);
  const lines = usageDetailLines(usage);
  usageWrap.title = lines.join("\n");

  for (const item of usageWrap.querySelectorAll<HTMLElement>(".composer-usage-item")) {
    const key = item.dataset.usageItem as "plan" | "cursor" | "other";
    const metric = metrics[key] ?? {};
    const value = item.querySelector<HTMLElement>(".composer-usage-value");
    const known = metric.unlimited === true || metric.percent !== undefined;
    const percent = metric.unlimited ? 0 : Math.min(100, Math.max(0, metric.percent ?? 0));
    const rounded = Math.round(percent);
    const label = metric.unlimited ? "∞" : known ? `${rounded}%` : usage ? "—" : "…";

    if (value) {
      value.textContent = label;
    }
    item.dataset.state = known ? "ready" : "unknown";
  }

  const plan = metrics.plan;
  const bar = usageWrap.querySelector<HTMLElement>(".composer-usage-bar");
  const fill = usageWrap.querySelector<HTMLElement>(".composer-usage-bar-fill");
  const planKnown = plan.unlimited === true || plan.percent !== undefined;
  const planPercent = plan.unlimited ? 0 : Math.min(100, Math.max(0, plan.percent ?? 0));
  const planRounded = Math.round(planPercent);
  const planLabel = plan.unlimited ? "∞" : planKnown ? `${planRounded}%` : usage ? "—" : "…";

  if (planKnown) {
    usageWrap.dataset.barState = "ready";
    usageWrap.dataset.ringLevel = usageRingLevel(planPercent, plan.unlimited === true);
  } else {
    usageWrap.dataset.barState = "unknown";
    delete usageWrap.dataset.ringLevel;
  }
  if (fill) {
    fill.style.width = `${planKnown && !plan.unlimited ? planPercent : 0}%`;
  }
  if (bar) {
    if (planKnown && !plan.unlimited) {
      bar.setAttribute("aria-valuenow", String(planRounded));
      bar.setAttribute("aria-valuetext", `${planRounded}%`);
    } else {
      bar.removeAttribute("aria-valuenow");
      bar.setAttribute("aria-valuetext", planLabel);
    }
  }
}

function renderSessionHomeUsage(usage: SessionUsage | undefined): void {
  const headline = usageHeadline(usage);
  const lines = usageDetailLines(usage);
  const ratio = usage && !usage.planUnlimited ? Math.min(1, Math.max(0, usage.used / usage.size)) : 0;
  const pct = Math.round(ratio * 100);
  const bar =
    usage && !usage.planUnlimited
      ? `<div class="session-home-usage-bar" role="presentation"><div class="session-home-usage-bar-fill" style="width:${pct}%"></div></div>`
      : "";
  if (!usage || usage.kind !== "plan") {
    sessionHomeUsageBody.dataset.barState = "unknown";
    delete sessionHomeUsageBody.dataset.ringLevel;
    delete sessionHomeUsageBody.dataset.level;
  } else if (usage.planUnlimited) {
    sessionHomeUsageBody.dataset.barState = "ready";
    sessionHomeUsageBody.dataset.ringLevel = "green";
    delete sessionHomeUsageBody.dataset.level;
  } else {
    sessionHomeUsageBody.dataset.barState = "ready";
    sessionHomeUsageBody.dataset.ringLevel = usageRingLevel(pct, false);
    delete sessionHomeUsageBody.dataset.level;
  }
  sessionHomeUsageBody.innerHTML = `<div class="session-home-usage-summary">
      <span class="session-home-usage-headline">${escapeHtml(headline)}</span>
      <span class="session-home-usage-caption">${escapeHtml(lines[0] ?? "")}</span>
    </div>${bar}<p class="session-home-usage-detail">${lines
    .slice(lines[0] ? 1 : 0)
    .map((line) => escapeHtml(line))
    .join("<br />")}</p>`;
}

function createHistoryDeleteButton(label: string, onDelete: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost history-delete-btn";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = `<span class="codicon codicon-trash" aria-hidden="true"></span>`;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onDelete();
  });
  return button;
}

// AI-assisted: idle-home history rows keep a separate delete control so opening a session stays a row click
function createSessionHomeListRow(options: {
  icon: string;
  title: string;
  subtitle?: string;
  action?: string;
  onClick: () => void;
  onDelete?: () => void;
}): HTMLElement {
  const row = document.createElement(options.onDelete ? "div" : "button");
  if (!options.onDelete) {
    (row as HTMLButtonElement).type = "button";
  } else {
    row.tabIndex = 0;
    row.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Enter" || key === " ") {
        event.preventDefault();
        options.onClick();
      }
    });
  }
  row.className = "session-home-list-row";
  row.setAttribute("role", "listitem");
  if (options.action) {
    row.dataset.action = options.action;
  }
  // AI-assisted: expose the full history title on hover when the idle-home row is truncated
  row.innerHTML = `<span class="session-home-list-icon codicon codicon-${options.icon}" aria-hidden="true"></span>
    <span class="session-home-list-text">
      <span class="session-home-list-title" title="${escapeHtml(options.title)}">${escapeHtml(options.title)}</span>
      ${options.subtitle ? `<span class="session-home-list-sub">${escapeHtml(options.subtitle)}</span>` : ""}
    </span>
    <span class="session-home-list-chevron codicon codicon-chevron-right" aria-hidden="true"></span>`;
  if (options.onDelete) {
    row.classList.add("session-home-list-row-deletable");
    row.appendChild(createHistoryDeleteButton("删除会话", options.onDelete));
  }
  row.addEventListener("click", options.onClick);
  return row;
}

function formatSessionUpdatedAt(iso: string | undefined): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleString();
}

function renderSessionHomeRecent(): void {
  sessionHomeRecentList.textContent = "";
  sessionHomeRecentList.appendChild(
    createSessionHomeListRow({
      icon: "add",
      title: "新建会话",
      action: "new",
      onClick: () => post({ type: "newSession" }),
    }),
  );
  const entries = recentSessions.slice(0, 5);
  for (const entry of entries) {
    sessionHomeRecentList.appendChild(
      createSessionHomeListRow({
        icon: "comment-discussion",
        title: entry.title,
        subtitle: formatSessionUpdatedAt(entry.updatedAt) || undefined,
        onClick: () => post({ type: "loadSession", sessionId: entry.sessionId, forceReload: true }),
        onDelete: () => post({ type: "deleteSession", sessionId: entry.sessionId }),
      }),
    );
  }
  if (entries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "session-home-list-empty";
    empty.textContent = "还没有已保存的会话";
    sessionHomeRecentList.appendChild(empty);
  }
}

function renderSessionHome(): void {
  renderSessionHomeUsage(session?.usage);
  renderSessionHomeRecent();
}

function showIdleHome(): boolean {
  return openTabs.length === 0 && hostSessionLoading === undefined;
}

function isPlanMenuOpen(): boolean {
  return !planMenu.classList.contains("hidden");
}

function closePlanMenu(): void {
  planMenu.classList.add("hidden");
  plansButton.classList.remove("active");
}

function renderPlanMenu(): void {
  const query = planSearchInput.value.trim();
  const entries =
    query.length > 0 && planSearchResults !== undefined ? planSearchResults : planCatalog.recent;

  planMenuHint.classList.toggle("hidden", entries.length > 0 || query.length === 0);
  planMenuHint.textContent = query.length > 0 ? "没有匹配的计划" : "";

  planMenuList.textContent = "";
  const newRow = document.createElement("button");
  newRow.type = "button";
  newRow.className = "menu-row";
  newRow.innerHTML = `${icon("add")} 新建计划`;
  newRow.addEventListener("click", () => {
    post({ type: "newPlan" });
    closePlanMenu();
  });
  planMenuList.appendChild(newRow);

  if (query.length === 0 && entries.length > 0) {
    const heading = document.createElement("div");
    heading.className = "menu-heading";
    heading.textContent = "最近 10 个计划";
    planMenuList.appendChild(heading);
  }

  for (const entry of entries) {
    const row = document.createElement("div");
    row.className = "plan-menu-row";

    const text = document.createElement("div");
    text.className = "plan-menu-row-text";
    const subtitle = entry.scope === "workspace" ? "工作区" : "用户目录";
    // AI-assisted: expose the full plan title on hover when the row is truncated
    text.innerHTML = `<span class="plan-menu-row-title" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</span><span class="plan-menu-row-sub">${escapeHtml(subtitle)}</span>`;

    const actions = document.createElement("div");
    actions.className = "plan-menu-row-actions";

    const openPlanBtn = document.createElement("button");
    openPlanBtn.type = "button";
    openPlanBtn.className = "ghost plan-menu-icon-btn";
    openPlanBtn.title = "打开计划";
    openPlanBtn.setAttribute("aria-label", "打开计划");
    openPlanBtn.innerHTML = `<span class="codicon codicon-go-to-file" aria-hidden="true"></span>`;
    openPlanBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      post({ type: "openPlan", path: entry.uri });
      closePlanMenu();
    });

    const openSessionBtn = document.createElement("button");
    openSessionBtn.type = "button";
    openSessionBtn.className = "ghost plan-menu-icon-btn";
    openSessionBtn.title = entry.sessionId ? "打开会话" : "尚未关联会话";
    openSessionBtn.setAttribute("aria-label", "打开会话");
    openSessionBtn.innerHTML = `<span class="codicon codicon-comment-discussion" aria-hidden="true"></span>`;
    openSessionBtn.disabled = !entry.sessionId;
    openSessionBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!entry.sessionId) {
        return;
      }
      post({ type: "openPlanSession", path: entry.uri });
      closePlanMenu();
    });

    // AI-assisted: plan history rows can delete the plan file without opening it
    const deletePlanBtn = createHistoryDeleteButton("删除计划", () => {
      post({ type: "deletePlan", path: entry.uri });
    });
    deletePlanBtn.classList.add("plan-menu-icon-btn");

    actions.append(openPlanBtn, openSessionBtn, deletePlanBtn);
    row.append(text, actions);
    planMenuList.appendChild(row);
  }
}

function updateSessionLayout(): void {
  const idle = showIdleHome();
  const idleChat = idle;
  composerFooter.classList.toggle("hidden", idle);
  sessionTopbar.classList.toggle("hidden", false);
  sessionHome.classList.toggle("hidden", !idleChat);
  sessionHome.setAttribute("aria-hidden", idleChat ? "false" : "true");
  transcript.classList.toggle("hidden", idle);
  if (idleChat) {
    renderSessionHome();
  }
  if (isPlanMenuOpen()) {
    renderPlanMenu();
  }
}

function schedulePlanSearch(): void {
  if (planSearchDebounce) {
    clearTimeout(planSearchDebounce);
  }
  planSearchDebounce = setTimeout(() => {
    const query = planSearchInput.value;
    if (!query.trim()) {
      planSearchResults = undefined;
      if (isPlanMenuOpen()) {
        renderPlanMenu();
      }
      return;
    }
    const requestId = ++planSearchRequestId;
    post({ type: "searchPlans", query, requestId });
  }, 200);
}

function isEditWithDiffs(item: Extract<ChatItem, { kind: "tool" }>): boolean {
  return item.toolKind === "edit" && item.diffs.length > 0;
}

/** Which DOM shape `renderItem` uses for a tool; must match `patchItem` replace logic. */
function toolDomPresentation(item: Extract<ChatItem, { kind: "tool" }>): string {
  if (item.toolKind === "think") {
    return "think";
  }
  if (isEditWithDiffs(item)) {
    return "edit-flat";
  }
  if (isFlatPathTool(item.toolKind) || isFlatFetchTool(item.toolKind)) {
    return "path-flat";
  }
  if (item.toolKind === "edit") {
    return "edit-pending";
  }
  return "collapsible";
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
  const executeCommand = executeToolCommandLine(item);
  const hint = executeCommand ? undefined : toolSummaryHint(item);
  const hintHtml = hint ? `<span class="tool-hint" title="${escapeHtml(hint)}">${escapeHtml(hint)}</span>` : "";
  const summaryTitle = executeCommand ?? item.title;
  const titleClass = executeCommand ? "tool-title tool-command-line" : "tool-title";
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
      <span class="${titleClass}" title="${escapeHtml(summaryTitle)}">${escapeHtml(summaryTitle)}</span>
      ${hintHtml}
      ${focusOutput}
      ${badge}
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
    streaming: isToolRunning(item.status),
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
      const outputClass = item.toolKind === "execute" ? "tool-terminal-output" : "";
      parts.push(
        `<div class="tool-section tool-section-output"><div class="tool-label">Output</div><pre class="${outputClass}">${escapeHtml(item.output!)}</pre></div>`,
      );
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
  const streaming = isToolRunning(status);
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
  const hidePreview = (compactChat && status === "completed") || oversized;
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

function startModeSwitchCountdown(element: HTMLElement, itemId: string, expiresAt: number): void {
  const existing = modeSwitchTimers.get(itemId);
  if (existing) {
    clearInterval(existing);
  }
  const label = element.querySelector<HTMLElement>(".mode-switch-countdown");
  const tick = (): void => {
    const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    if (label) {
      label.textContent = seconds > 0 ? `${seconds}s` : "0s";
    }
    if (seconds <= 0) {
      clearInterval(modeSwitchTimers.get(itemId));
      modeSwitchTimers.delete(itemId);
    }
  };
  tick();
  modeSwitchTimers.set(itemId, setInterval(tick, 250));
}

function renderQuestionCard(item: Extract<ChatItem, { kind: "question" }>): string {
  if (item.resolved) {
    return `<div class="permission"><div class="permission-title">${escapeHtml(item.title)}</div><span class="resolved">${escapeHtml(item.resolved.label)}</span></div>`;
  }
  const questions = item.questions
    .map((question) => {
      const inputType = question.allowMultiple ? "checkbox" : "radio";
      const options = question.options
        .map(
          (option) =>
            `<label class="question-option"><input type="${inputType}" name="${escapeHtml(item.id)}-${escapeHtml(question.id)}" value="${escapeHtml(option.id)}" /> ${escapeHtml(option.label)}</label>`,
        )
        .join("");
      return `<div class="question-block" data-question-id="${escapeHtml(question.id)}"><div class="question-prompt">${escapeHtml(question.prompt)}</div>${options}</div>`;
    })
    .join("");
  return `<div class="permission question-card">
    <div class="permission-title">${escapeHtml(item.title)}</div>
    ${questions}
    <div class="permission-actions">
      <button type="button" class="interact-btn" data-action="answered">提交</button>
      <button type="button" class="interact-btn" data-action="skipped">跳过</button>
      <button type="button" class="interact-btn" data-action="cancelled">取消</button>
    </div>
  </div>`;
}

function renderPlanApprovalCard(item: Extract<ChatItem, { kind: "plan_approval" }>): string {
  if (item.resolved) {
    return `<div class="permission"><div class="permission-title">${escapeHtml(item.title)}</div><span class="resolved">${escapeHtml(item.resolved.label)}</span></div>`;
  }
  const preview = item.plan.trim().slice(0, 1200);
  const todos = item.todos
    .map((todo) => `<li class="${escapeHtml(todo.status)}">${escapeHtml(todo.content)}</li>`)
    .join("");
  const open = item.planUri
    ? `<button type="button" class="ghost open-plan-uri" data-plan-uri="${escapeHtml(item.planUri)}" title="打开计划" aria-label="打开计划"><span class="codicon codicon-go-to-file" aria-hidden="true"></span></button>`
    : "";
  return `<div class="permission plan-approval-card">
    <div class="permission-title">${escapeHtml(item.title)}${open}</div>
    ${item.overview ? `<p class="permission-detail">${escapeHtml(item.overview)}</p>` : ""}
    ${preview ? `<pre class="permission-detail plan-approval-body">${escapeHtml(preview)}</pre>` : ""}
    ${todos ? `<ul class="plan-approval-todos">${todos}</ul>` : ""}
    <div class="permission-actions">
      <button type="button" class="interact-btn allow_once" data-action="accepted">接受</button>
      <button type="button" class="interact-btn" data-action="rejected">要求修改</button>
      <button type="button" class="interact-btn" data-action="cancelled">取消</button>
    </div>
  </div>`;
}

function renderElicitationCard(item: Extract<ChatItem, { kind: "elicitation" }>): string {
  if (item.resolved) {
    return `<div class="permission"><div class="permission-title">${escapeHtml(item.message)}</div><span class="resolved">${escapeHtml(item.resolved.label)}</span></div>`;
  }
  const fields = item.fields
    .map((field) => {
      if (field.enumValues && field.enumValues.length > 0) {
        const options = field.enumValues
          .map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
          .join("");
        return `<label class="elicit-field">${escapeHtml(field.title)}<select data-field="${escapeHtml(field.name)}">${options}</select></label>`;
      }
      if (field.type === "boolean") {
        return `<label class="elicit-field"><input type="checkbox" data-field="${escapeHtml(field.name)}" /> ${escapeHtml(field.title)}</label>`;
      }
      const inputType = field.type === "number" || field.type === "integer" ? "number" : "text";
      return `<label class="elicit-field">${escapeHtml(field.title)}<input type="${inputType}" data-field="${escapeHtml(field.name)}" ${field.required ? "required" : ""} /></label>`;
    })
    .join("");
  const url = item.url
    ? `<button type="button" class="ghost" data-href="${escapeHtml(item.url)}">打开链接</button>`
    : "";
  return `<div class="permission elicitation-card">
    <div class="permission-title">${escapeHtml(item.message)}</div>
    ${url}
    ${fields}
    <div class="permission-actions">
      <button type="button" class="interact-btn allow_once" data-action="accept">提交</button>
      <button type="button" class="interact-btn" data-action="decline">拒绝</button>
      <button type="button" class="interact-btn" data-action="cancelled">取消</button>
    </div>
  </div>`;
}

function postInteraction(item: HTMLElement, action: string): void {
  const id = item.dataset.id;
  if (!id) {
    return;
  }
  if (item.classList.contains("item-question") && action === "answered") {
    const answers: { questionId: string; selectedOptionIds: string[] }[] = [];
    for (const block of item.querySelectorAll<HTMLElement>(".question-block")) {
      const questionId = block.dataset.questionId;
      if (!questionId) {
        continue;
      }
      const selected = [...block.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => input.value);
      answers.push({ questionId, selectedOptionIds: selected });
    }
    post({ type: "interaction", id, action, answers });
    return;
  }
  if (item.classList.contains("item-elicitation") && action === "accept") {
    const content: Record<string, unknown> = {};
    for (const field of item.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-field]")) {
      const name = field.dataset.field;
      if (!name) {
        continue;
      }
      const inputType = "type" in field ? field.type : "";
      if (inputType === "checkbox") {
        content[name] = (field as HTMLInputElement).checked;
      } else if (inputType === "number") {
        content[name] = field.value === "" ? "" : Number(field.value);
      } else {
        content[name] = field.value;
      }
    }
    post({ type: "interaction", id, action, content });
    return;
  }
  post({ type: "interaction", id, action });
}

function renderItem(item: ChatItem): HTMLElement {
  const element = document.createElement("div");
  element.className = `item item-${item.kind}`;
  element.dataset.id = item.id;

  switch (item.kind) {
    case "user": {
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      if (item.contexts.length > 0) {
        const contextWrap = document.createElement("div");
        contextWrap.className = "msg-contexts";
        for (const attachment of item.contexts) {
          contextWrap.appendChild(createCtxChipElement(userAttachmentToChip(attachment)));
        }
        bubble.appendChild(contextWrap);
      }
      const textEl = document.createElement("div");
      textEl.className = "user-text";
      fillUserMessageText(textEl, item);
      bubble.appendChild(textEl);
      element.appendChild(bubble);
      break;
    }
    case "assistant": {
      element.innerHTML = `
        <div class="author">${icon("sparkle")}<span>Grok Build</span></div>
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
      const openPlanBtn = item.planUri
        ? `<button type="button" class="ghost open-plan-uri plan-card-open" data-plan-uri="${escapeHtml(item.planUri)}" title="打开计划" aria-label="打开计划"><span class="codicon codicon-go-to-file" aria-hidden="true"></span></button>`
        : "";
      element.innerHTML = `
        <div class="plan">
          <div class="plan-header">
            <div class="plan-title">Plan</div>
            ${openPlanBtn}
          </div>
          <ul>${item.entries
            .map(
              (entry) =>
                `<li class="${entry.status}">${planTodoStatusIconHtml(entry.status as import("../plans/planFileFormat.ts").PlanTodoStatus)}${escapeHtml(entry.content)}</li>`,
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
      element.classList.add("item-permission");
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
    case "mode_switch": {
      element.classList.add("item-permission", "item-mode-switch");
      const allow = item.options.find((option) => option.kind === "allow_once") ?? item.options[0];
      const reject = item.options.find((option) => option.kind === "reject_once" || option.kind.includes("reject"));
      element.innerHTML = `
        <div class="mode-switch">
          <div class="mode-switch-title"><span class="codicon codicon-sync"></span> Switch Mode: ${escapeHtml(item.targetModeLabel)}</div>
          ${item.explanation ? `<p class="mode-switch-detail">${escapeHtml(item.explanation)}</p>` : ""}
          ${
            item.resolved
              ? `<span class="resolved">${escapeHtml(item.resolved.label)}</span>`
              : `<div class="mode-switch-actions">
                  <span class="mode-switch-countdown" data-expires="${item.expiresAt}">15s</span>
                  ${allow ? `<button class="perm-btn allow_once" data-option="${escapeHtml(allow.optionId)}">立即切换</button>` : ""}
                  ${reject ? `<button class="perm-btn reject_once" data-option="${escapeHtml(reject.optionId)}">取消</button>` : ""}
                </div>`
          }
        </div>`;
      if (!item.resolved) {
        startModeSwitchCountdown(element, item.id, item.expiresAt);
      }
      break;
    }
    case "plan_link": {
      element.innerHTML = `
        <div class="plan-link-card">
          <button type="button" class="ghost open-plan-uri plan-link-open" data-plan-uri="${escapeHtml(item.planUri)}" title="打开计划" aria-label="打开计划"><span class="codicon codicon-go-to-file" aria-hidden="true"></span></button>
          <span class="plan-link-title">${escapeHtml(item.title)}</span>
        </div>`;
      break;
    }
    case "question": {
      element.classList.add("item-permission", "item-question");
      element.innerHTML = renderQuestionCard(item);
      break;
    }
    case "plan_approval": {
      element.classList.add("item-permission", "item-plan-approval");
      element.innerHTML = renderPlanApprovalCard(item);
      break;
    }
    case "elicitation": {
      element.classList.add("item-permission", "item-elicitation");
      element.innerHTML = renderElicitationCard(item);
      break;
    }
  }

  return element;
}

function updateAssistant(element: HTMLElement, item: Extract<ChatItem, { kind: "assistant" }>): void {
  const body = element.querySelector<HTMLElement>(".md");
  if (body) {
    body.classList.toggle("streaming", item.streaming);
    renderAssistantMarkdown(body, item.id, item.text, item.streaming);
  }
}

function updateThinking(element: HTMLElement, item: Extract<ChatItem, { kind: "thinking" }>): void {
  updateThoughtDetails(element, {
    streaming: item.streaming,
    label: thinkingSummaryLabel(item),
    bodyText: item.text,
  });
  transcriptAutoScroll.followItemScroll(element, { streaming: item.streaming });
}

function updateThinkTool(element: HTMLElement, item: Extract<ChatItem, { kind: "tool" }>): void {
  updateThoughtDetails(element, {
    streaming: isToolRunning(item.status),
    label: thinkToolSummaryLabel(item.status, item.at, item.completedAt),
    bodyText: item.output ?? "",
  });
  transcriptAutoScroll.followItemScroll(element, {
    streaming: isToolRunning(item.status),
  });
}

function updateTool(element: HTMLElement, item: Extract<ChatItem, { kind: "tool" }>): void {
  const pathFlat = element.querySelector<HTMLElement>(".path-tool-flat");
  if (pathFlat) {
    pathFlat.innerHTML = isFlatFetchTool(item.toolKind) ? renderFetchToolCard(item) : renderPathToolCard(item);
    transcriptAutoScroll.followItemScroll(element, { streaming: isToolRunning(item.status) });
    return;
  }
  const flat = element.querySelector<HTMLElement>(".tool-edit-flat");
  if (flat) {
    flat.innerHTML = item.diffs.map((diff, index) => renderFileEditCard(diff, index, item.status)).join("");
    transcriptAutoScroll.followItemScroll(element, { streaming: isToolRunning(item.status) });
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
  transcriptAutoScroll.followItemScroll(element, { streaming: isToolRunning(item.status) });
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
      transcriptAutoScroll.followItemScroll(element, { streaming: item.streaming });
    } else if (item.kind === "thinking") {
      updateThinking(element, item);
    } else if (item.kind === "user") {
      const body = element.querySelector<HTMLElement>(".user-text");
      if (body) {
        fillUserMessageText(body, item);
        transcriptAutoScroll.followItemScroll(element);
      }
    }
  }
}

function userMessageElements(): HTMLElement[] {
  return [...transcript.querySelectorAll<HTMLElement>(".item-user")];
}

function highlightUserMessageNavTarget(element: HTMLElement | undefined): void {
  for (const entry of transcript.querySelectorAll<HTMLElement>(".item-user-nav-target")) {
    entry.classList.remove("item-user-nav-target");
  }
  element?.classList.add("item-user-nav-target");
}

/** Live tail: following the newest part of the transcript (not pinned to a user bubble). */
function isUserMessageNavAtLiveTail(): boolean {
  return userMessageNavIndex < 0;
}

function enterUserMessageLiveTail(): void {
  userMessageNavIndex = -1;
  highlightUserMessageNavTarget(undefined);
  transcriptAutoScroll.scrollToBottom({ force: true });
  updateUserMessageNavButtons();
}

function updateUserMessageNavButtons(): void {
  const count = userMessageElements().length;
  if (count === 0) {
    userMsgPrev.disabled = true;
    userMsgNext.disabled = true;
    return;
  }
  if (isUserMessageNavAtLiveTail()) {
    userMsgPrev.disabled = false;
    userMsgNext.disabled = true;
    return;
  }
  userMsgPrev.disabled = userMessageNavIndex <= 0;
  userMsgNext.disabled = false;
}

function resetUserMessageNav(): void {
  userMessageNavIndex = -1;
  highlightUserMessageNavTarget(undefined);
  updateUserMessageNavButtons();
}

function goToUserMessage(index: number): void {
  const users = userMessageElements();
  if (users.length === 0) {
    resetUserMessageNav();
    return;
  }
  const next = Math.max(0, Math.min(index, users.length - 1));
  userMessageNavIndex = next;
  transcriptAutoScroll.detachFromBottom();
  const target = users[next];
  highlightUserMessageNavTarget(target);
  scrollIntoViewIfSupported(target, { behavior: "smooth", block: "start" });
  updateUserMessageNavButtons();
}

function transcriptMatchesSession(): boolean {
  const sid = session?.sessionId ?? null;
  return sid === transcriptSessionId;
}

function applyTranscript(items: ChatItem[]): void {
  pendingDeltaIds.clear();
  clearAllAssistantMarkdownThrottles();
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
  resetUserMessageNav();
  transcriptAutoScroll.scrollToBottom({ force: true });
}

function prependTranscriptItems(items: ChatItem[]): void {
  if (items.length === 0) {
    return;
  }
  const prevScrollHeight = transcript.scrollHeight;
  const prevScrollTop = transcript.scrollTop;
  const fragment = document.createDocumentFragment();
  for (const item of items) {
    itemData.set(item.id, item);
    const element = renderItem(item);
    itemElements.set(item.id, element);
    fragment.appendChild(element);
  }
  transcript.insertBefore(fragment, transcript.firstChild);
  transcript.scrollTop = prevScrollTop + (transcript.scrollHeight - prevScrollHeight);
}

/** Host sends a visible slice; older rows load on scroll via `loadOlderTranscript`. */
function setTranscript(items: ChatItem[]): void {
  const generation = ++transcriptRenderGeneration;
  const run = (): void => {
    if (generation !== transcriptRenderGeneration) {
      return;
    }
    applyTranscript(items);
  };
  if (items.length > TRANSCRIPT_UI_CHUNK_THRESHOLD) {
    requestAnimationFrame(run);
  } else {
    run();
  }
}

let transcriptHasOlder = false;
let transcriptLoadingOlder = false;

function onTranscriptScroll(): void {
  transcriptAutoScroll.updateStickFromScroll();
  if (!transcriptHasOlder || transcriptLoadingOlder) {
    return;
  }
  if (transcript.scrollTop > TRANSCRIPT_UI_SCROLL_LOAD_PX) {
    return;
  }
  transcriptLoadingOlder = true;
  post({ type: "loadOlderTranscript" });
}

function addItem(item: ChatItem, insertBeforeId?: string): void {
  itemData.set(item.id, item);
  const element = renderItem(item);
  itemElements.set(item.id, element);
  if (insertBeforeId) {
    const before = itemElements.get(insertBeforeId);
    if (before) {
      transcript.insertBefore(element, before);
    } else {
      transcript.appendChild(element);
    }
  } else {
    transcript.appendChild(element);
  }
  if (item.kind === "user" && userMessageNavIndex >= 0) {
    userMessageNavIndex += 1;
  }
  updateUserMessageNavButtons();
  if (item.kind === "user") {
    transcriptAutoScroll.scrollToBottom({ force: true });
  } else {
    transcriptAutoScroll.scrollToBottom();
  }
}

function removeItem(id: string): void {
  pendingDeltaIds.delete(id);
  clearAssistantMarkdownThrottle(id);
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
    transcriptAutoScroll.followItemScroll(element, { streaming: merged.streaming });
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
    if (toolDomPresentation(current) === toolDomPresentation(merged)) {
      updateTool(element, merged);
      return;
    }
  }

  const replacement = renderItem(merged);
  element.replaceWith(replacement);
  itemElements.set(id, replacement);
  transcriptAutoScroll.followItemScroll(replacement, {
    streaming:
      (merged.kind === "thinking" && merged.streaming) ||
      (merged.kind === "tool" && isToolRunning(merged.status)),
  });
}

function formatTabTime(ms: number | undefined): string {
  if (!ms) {
    return "—";
  }
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "—";
  }
}

function usageTabLine(usage: SessionUsage | undefined): string | undefined {
  if (!usage) {
    return undefined;
  }
  const pct = Math.round((usage.used / usage.size) * 100);
  if (usage.kind === "plan") {
    return `Plan usage ~${pct}%`;
  }
  return `Context ${pct}% (${usage.used.toLocaleString()} / ${usage.size.toLocaleString()})`;
}

function hideSessionTabTip(): void {
  sessionTabTip?.remove();
  sessionTabTip = undefined;
}

function showSessionTabTip(tab: OpenSessionTab, anchor: HTMLElement): void {
  hideSessionTabTip();
  const rect = anchor.getBoundingClientRect();
  const tip = document.createElement("div");
  tip.className = "session-tab-tip";
  tip.setAttribute("role", "tooltip");
  const lines: { label: string; value: string }[] = [
    { label: "Opened", value: formatTabTime(tab.openedAt) },
    { label: "Updated", value: tab.updatedAt ? formatTabTime(Date.parse(tab.updatedAt)) : "—" },
    { label: "Workspace", value: tab.workspace ?? "—" },
  ];
  if (tab.model) {
    lines.push({ label: "Model", value: tab.model });
  }
  if (tab.mode) {
    lines.push({ label: "Mode", value: tab.mode });
  }
  const usageLine = usageTabLine(tab.usage);
  if (usageLine) {
    lines.push({ label: "Usage", value: usageLine });
  }
  const rows = lines
    .map(
      (line) => `<dt>${escapeHtml(line.label)}</dt><dd>${escapeHtml(line.value)}</dd>`,
    )
    .join("");
  tip.innerHTML = `<div class="session-tab-tip-title">${escapeHtml(tab.title)}</div><dl>${rows}</dl>`;
  document.body.appendChild(tip);
  const tipRect = tip.getBoundingClientRect();
  const gap = 8;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  let top = rect.bottom + gap;
  left = Math.max(gap, Math.min(left, window.innerWidth - tipRect.width - gap));
  top = Math.max(gap, Math.min(top, window.innerHeight - tipRect.height - gap));
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
  sessionTabTip = tip;
}

function sessionTabIndicatorAtStart(): boolean {
  const platform = navigator.platform ?? "";
  const ua = navigator.userAgent ?? "";
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Macintosh/i.test(ua);
}

function bannerDismissHtml(): string {
  return `<button type="button" class="ghost banner-dismiss" data-banner-action="dismiss" aria-label="Dismiss" title="Dismiss">${icon("close")}</button>`;
}

function refreshSessionLoaderOverlay(hasError = false): void {
  if (hasError) {
    sessionLoader.classList.add("hidden");
    sessionLoader.setAttribute("aria-busy", "false");
    transcript.classList.remove("transcript-behind-loader");
    updateSessionLayout();
    return;
  }
  const label = hostSessionLoading ?? (hostConnecting ? "Connecting to agent…" : undefined);
  if (!label) {
    sessionLoader.classList.add("hidden");
    sessionLoader.setAttribute("aria-busy", "false");
    transcript.classList.remove("transcript-behind-loader");
    updateSessionLayout();
    return;
  }
  sessionLoader.classList.remove("hidden");
  sessionLoader.setAttribute("aria-busy", "true");
  sessionLoaderText.textContent = label;
  transcript.classList.add("transcript-behind-loader");
  updateSessionLayout();
}

let composerDraftSaveTimer: ReturnType<typeof setTimeout> | undefined;
let composerDraftSaveSessionId: string | null | undefined;

function saveComposerDraftForSession(sessionId: string | null | undefined, immediate = false): void {
  if (!sessionId) {
    return;
  }
  if (immediate) {
    if (composerDraftSaveTimer) {
      clearTimeout(composerDraftSaveTimer);
      composerDraftSaveTimer = undefined;
    }
    composerDraftSaveSessionId = undefined;
    composerDraftBySession.set(sessionId, input.innerHTML);
    return;
  }
  composerDraftSaveSessionId = sessionId;
  if (composerDraftSaveTimer) {
    return;
  }
  composerDraftSaveTimer = setTimeout(() => {
    composerDraftSaveTimer = undefined;
    const pendingId = composerDraftSaveSessionId;
    composerDraftSaveSessionId = undefined;
    if (pendingId) {
      composerDraftBySession.set(pendingId, input.innerHTML);
    }
  }, 200);
}

function restoreComposerDraftForSession(sessionId: string | null | undefined): void {
  clearComposer(input);
  const saved = sessionId ? composerDraftBySession.get(sessionId) : undefined;
  if (saved) {
    input.innerHTML = saved;
    syncComposerEmptyState(input);
  }
  resizeComposer(input);
}

function saveAttachmentBarForSession(sessionId: string | null | undefined): void {
  if (sessionId) {
    attachmentBarBySession.set(sessionId, contexts);
  }
}

function restoreAttachmentBarForSession(sessionId: string | null | undefined): void {
  if (!sessionId) {
    renderContexts([]);
    return;
  }
  const saved = attachmentBarBySession.get(sessionId);
  renderContexts(saved ?? []);
}

function switchComposerSession(nextSessionId: string | null | undefined): void {
  if (composerBoundSessionId === nextSessionId) {
    return;
  }
  saveComposerDraftForSession(composerBoundSessionId, true);
  saveAttachmentBarForSession(composerBoundSessionId);
  composerBoundSessionId = nextSessionId;
  restoreComposerDraftForSession(nextSessionId);
  restoreAttachmentBarForSession(nextSessionId);
}

function sessionTabStateMarkup(stateClass: string): string {
  if (stateClass === "busy") {
    return `<span class="session-tab-state busy" data-state="busy"><span class="spinner" aria-label="running"></span></span>`;
  }
  if (stateClass === "connecting") {
    return `<span class="session-tab-state connecting" data-state="connecting"><span class="spinner" aria-label="connecting"></span></span>`;
  }
  return `<span class="session-tab-state idle" data-state="idle" aria-hidden="true"></span>`;
}

function applySessionTabState(stateEl: HTMLElement, stateClass: string): void {
  if (stateEl.dataset.state === stateClass) {
    return;
  }
  stateEl.outerHTML = sessionTabStateMarkup(stateClass);
}

function sessionTabInnerHtml(tab: OpenSessionTab, stateClass: string): string {
  const indicator = `<span class="session-tab-indicator">
    ${sessionTabStateMarkup(stateClass)}
    <button type="button" class="ghost session-tab-close" aria-label="Close session" title="Close session">${icon("close")}</button>
  </span>`;
  const label = `<span class="session-tab-label">${escapeHtml(tab.title)}</span>`;
  return sessionTabIndicatorAtStart() ? `${indicator}${label}` : `${label}${indicator}`;
}

function wireSessionTabButton(tabElement: HTMLElement, tab: OpenSessionTab): void {
  tabElement.classList.add(sessionTabIndicatorAtStart() ? "session-tab-indicator-start" : "session-tab-indicator-end");
  tabElement.title = "";
  tabElement.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest(".session-tab-close")) {
      return;
    }
    if (tab.sessionId === session?.sessionId) {
      return;
    }
    saveComposerDraftForSession(session?.sessionId ?? null, true);
    markActiveSessionTab(tab.sessionId);
    post({ type: "loadSession", sessionId: tab.sessionId });
  });
  tabElement.querySelector<HTMLButtonElement>(".session-tab-close")?.addEventListener("click", (event) => {
    event.stopPropagation();
    hideSessionTabTip();
    composerDraftBySession.delete(tab.sessionId);
    attachmentBarBySession.delete(tab.sessionId);
    const closingId = tab.sessionId;
    const wasActive = session?.sessionId === closingId;
    if (wasActive) {
      openTabs = openTabs.filter((entry) => entry.sessionId !== closingId);
      renderOpenTabs(openTabs);
    }
    post({ type: "closeSession", sessionId: closingId });
  });
  tabElement.addEventListener("mouseenter", () => showSessionTabTip(tab, tabElement));
  tabElement.addEventListener("mouseleave", hideSessionTabTip);
  tabElement.addEventListener("focus", () => showSessionTabTip(tab, tabElement));
  tabElement.addEventListener("blur", hideSessionTabTip);
}

function updateSessionTabsScrollButtons(): void {
  const element = sessionTabsElement;
  const atStart = element.scrollLeft <= 1;
  const atEnd = element.scrollLeft + element.clientWidth >= element.scrollWidth - 1;
  sessionTabsLeft.disabled = atStart || element.scrollWidth <= element.clientWidth;
  sessionTabsRight.disabled = atEnd || element.scrollWidth <= element.clientWidth;
}

/** Highlight a tab before the host answers — makes cached switches feel instant. */
function markActiveSessionTab(sessionId: string): void {
  const tab = openTabs.find((entry) => entry.sessionId === sessionId);
  if (!tab) {
    return;
  }
  if (session) {
    session = { ...session, sessionId, title: tab.title };
  }
  sessionTabsElement.querySelectorAll<HTMLElement>(".session-tab").forEach((button) => {
    const id = button.dataset.sessionId;
    const active = id === sessionId;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
    button.tabIndex = active ? 0 : -1;
  });
}

function renderOpenTabs(tabs: OpenSessionTab[]): void {
  openTabs = tabs;
  const activeId = session?.sessionId ?? undefined;
  const signature = tabs.map((tab) => `${tab.sessionId}:${tab.title}:${tab.busy}:${tab.connecting}`).join("|");
  if (sessionTabsElement.dataset.signature === signature && sessionTabsElement.childElementCount === tabs.length) {
    sessionTabsElement.querySelectorAll<HTMLElement>(".session-tab").forEach((button) => {
      const id = button.dataset.sessionId;
      const tab = tabs.find((entry) => entry.sessionId === id);
      button.classList.toggle("active", id === activeId);
      button.setAttribute("aria-selected", id === activeId ? "true" : "false");
      button.tabIndex = id === activeId ? 0 : -1;
      if (tab) {
        const stateClass = tab.connecting ? "connecting" : tab.busy ? "busy" : "idle";
        const stateEl = button.querySelector<HTMLElement>(".session-tab-state");
        if (stateEl) {
          applySessionTabState(stateEl, stateClass);
        }
        const labelEl = button.querySelector<HTMLElement>(".session-tab-label");
        if (labelEl) {
          labelEl.textContent = tab.title;
        }
      }
    });
    pinRootScrollTop();
    updateSessionTabsScrollButtons();
    return;
  }
  sessionTabsElement.dataset.signature = signature;
  sessionTabsElement.textContent = "";
  if (tabs.length === 0) {
    updateSessionTabsScrollButtons();
    return;
  }
  for (const tab of tabs) {
    const tabElement = document.createElement("div");
    tabElement.className = "session-tab";
    tabElement.dataset.sessionId = tab.sessionId;
    tabElement.setAttribute("role", "tab");
    tabElement.setAttribute("aria-selected", tab.sessionId === activeId ? "true" : "false");
    tabElement.tabIndex = tab.sessionId === activeId ? 0 : -1;
    if (tab.sessionId === activeId) {
      tabElement.classList.add("active");
    }
    const stateClass = tab.connecting ? "connecting" : tab.busy ? "busy" : "idle";
    tabElement.innerHTML = sessionTabInnerHtml(tab, stateClass);
    wireSessionTabButton(tabElement, tab);
    sessionTabsElement.appendChild(tabElement);
  }
  const active = sessionTabsElement.querySelector<HTMLElement>(`.session-tab[data-session-id="${activeId ?? ""}"]`);
  scrollSessionTabIntoView(active);
  pinRootScrollTop();
  updateSessionTabsScrollButtons();
  updateSessionLayout();
}

function renderSession(next: SessionSummary): void {
  session = next;
  if (next.sessionId) {
    openTabs = openTabs.map((tab) =>
      tab.sessionId === next.sessionId ? { ...tab, title: next.title } : tab,
    );
    renderOpenTabs(openTabs);
  }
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
  if (showIdleHome()) {
    renderSessionHomeUsage(next.usage);
  }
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

function attachmentFromChip(chip: ContextChip): UserMessageAttachment {
  return {
    kind: chip.kind,
    label: chip.label,
    ...(chip.detail ? { detail: chip.detail } : {}),
    ...(chip.path ? { path: chip.path } : {}),
    ...(chip.range ? { range: chip.range } : {}),
    ...(chip.mimeType ? { mimeType: chip.mimeType } : {}),
    ...(chip.text ? { text: chip.text } : {}),
  };
}

function composerLayoutToParts(root: HTMLElement): UserMessagePart[] {
  return serializeComposerLayout(root).map((part) =>
    part.type === "text" ? part : { type: "mention", mention: attachmentFromChip(part.chip) },
  );
}

/** Render user-bubble text, keeping inline `@` file chips in composer order. */
// AI-assisted: do not flatten inline mentions to the top of the user bubble
function fillUserMessageText(textEl: HTMLElement, item: UserItem): void {
  textEl.textContent = "";
  if (!item.parts || item.parts.length === 0) {
    textEl.textContent = item.text;
    return;
  }
  for (const part of item.parts) {
    if (part.type === "text") {
      textEl.appendChild(document.createTextNode(part.text));
      continue;
    }
    const chip = createCtxChipElement(userAttachmentToChip(part.mention));
    chip.classList.add("msg-inline-chip");
    textEl.appendChild(chip);
  }
}

function userAttachmentToChip(attachment: UserMessageAttachment): ContextChip {
  const kind = attachment.kind ?? "file";
  return {
    id: "user-msg-ctx",
    kind,
    label: attachment.label,
    ...(attachment.detail ? { detail: attachment.detail } : {}),
    ...(attachment.path ? { path: attachment.path } : {}),
    ...(attachment.range ? { range: attachment.range } : {}),
    ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
    ...(attachment.text ? { text: attachment.text } : {}),
  };
}

function createCtxChipElement(chip: ContextChip, onRemove?: () => void): HTMLElement {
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
    const chipIcon = chip.kind === "file" ? "file" : chip.kind === "diagnostics" ? "warning" : "edit";
    const line = chip.detail ?? chip.label;
    body = `${icon(chipIcon)}<span class="ctx-label">${escapeHtml(line)}</span>`;
  }
  const removeHtml = onRemove ? `<button class="chip-remove" aria-label="Remove">${icon("close")}</button>` : "";
  element.innerHTML = `${thumb}${body}${removeHtml}`;
  const thumbEl = element.querySelector<HTMLImageElement>(".ctx-thumb");
  if (thumbEl) {
    thumbEl.addEventListener("click", (event) => {
      event.stopPropagation();
      openImagePreview(thumbEl.src);
    });
  }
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
  if (onRemove) {
    const removeButton = element.querySelector<HTMLButtonElement>(".chip-remove");
    removeButton?.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    removeButton?.addEventListener("click", (event) => {
      event.stopPropagation();
      onRemove();
    });
  }
  return element;
}

function stampComposerTokenDataset(element: HTMLElement, chip: ContextChip): void {
  element.dataset.mentionId = chip.id;
  element.dataset.kind = chip.kind;
  element.dataset.label = chip.label;
  if (chip.detail) {
    element.dataset.detail = chip.detail;
  }
  if (chip.path) {
    element.dataset.path = chip.path;
  }
  if (chip.range) {
    element.dataset.rangeStart = String(chip.range.start);
    element.dataset.rangeEnd = String(chip.range.end);
  }
}

function createComposerMentionToken(chip: ContextChip): HTMLElement {
  const element = createCtxChipElement(chip, () => {
    element.remove();
    composerChanged();
  });
  element.classList.add(COMPOSER_TOKEN_CLASS);
  element.contentEditable = "false";
  stampComposerTokenDataset(element, chip);
  return element;
}

function composerChanged(): void {
  syncComposerEmptyState(input);
  resizeComposer(input);
  scheduleComposerMenus();
  saveComposerDraftForSession(session?.sessionId ?? null);
}

function renderContexts(next: ContextChip[]): void {
  contexts = next;
  if (session?.sessionId) {
    attachmentBarBySession.set(session.sessionId, next.map((chip) => ({ ...chip })));
  }
  contextsElement.textContent = "";
  if (next.length === 0) {
    contextsElement.classList.add("hidden");
    return;
  }
  contextsElement.classList.remove("hidden");
  for (const chip of next) {
    contextsElement.appendChild(
      createCtxChipElement(chip, () => {
        post({ type: "removeContext", id: chip.id });
        contexts = contexts.filter((entry) => entry.id !== chip.id);
        renderContexts(contexts);
      }),
    );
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
  banner.innerHTML = `<span class="banner-text">${escapeHtml(text)}</span>${bannerDismissHtml()}`;
}

/** Error banner with recovery actions, mirroring the chat UI's error rows. */
function showError(text: string): void {
  banner.classList.remove("hidden");
  banner.className = "banner error";
  banner.innerHTML = `<span class="banner-text">${escapeHtml(text)}</span>
    <span class="banner-actions">
      <button class="link-btn" data-banner-action="retry">Retry</button>
      <button class="link-btn" data-banner-action="log">Show Log</button>
    </span>
    ${bannerDismissHtml()}`;
}

banner.addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>("[data-banner-action]")?.dataset.bannerAction;
  if (action === "dismiss") {
    hideBanner();
  } else if (action === "retry") {
    hideBanner();
    post({ type: "retry" });
  } else if (action === "log") {
    post({ type: "showLog" });
  }
});

function renderSessions(sessions: { sessionId: string; title: string; updatedAt?: string }[]): void {
  recentSessions = sessions;
  if (showIdleHome()) {
    renderSessionHomeRecent();
  }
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
    const row = document.createElement("div");
    row.className = "menu-row session-menu-row";
    if (session?.sessionId === entry.sessionId) {
      row.classList.add("current");
    }
    const title = document.createElement("span");
    title.className = "session-menu-row-title";
    title.textContent = entry.title;
    // AI-assisted: show the full session title on hover when the row is truncated
    title.title = entry.title;
    row.append(title, createHistoryDeleteButton("删除会话", () => {
      post({ type: "deleteSession", sessionId: entry.sessionId });
    }));
    row.addEventListener("click", () => {
      post({ type: "loadSession", sessionId: entry.sessionId, forceReload: true });
      sessionMenu.classList.add("hidden");
    });
    sessionMenu.appendChild(row);
  }
}

/* -------------------------------- events --------------------------------- */

transcript.addEventListener("scroll", onTranscriptScroll, { passive: true });
transcriptTop.addEventListener("click", () => {
  transcriptAutoScroll.detachFromBottom();
  transcript.scrollTo({ top: 0, behavior: "smooth" });
});

transcriptBottom.addEventListener("click", () => {
  enterUserMessageLiveTail();
});

userMsgPrev.addEventListener("click", () => {
  const users = userMessageElements();
  if (users.length === 0) {
    return;
  }
  if (isUserMessageNavAtLiveTail()) {
    goToUserMessage(users.length - 1);
    return;
  }
  goToUserMessage(userMessageNavIndex - 1);
});

userMsgNext.addEventListener("click", () => {
  const users = userMessageElements();
  if (users.length === 0) {
    return;
  }
  if (isUserMessageNavAtLiveTail()) {
    return;
  }
  if (userMessageNavIndex >= users.length - 1) {
    enterUserMessageLiveTail();
    return;
  }
  goToUserMessage(userMessageNavIndex + 1);
});

sendButton.addEventListener("click", () => {
  const { text, mentions } = serializeComposer(input);
  if (text.length === 0 && mentions.length === 0) {
    return;
  }
  const parts = mentions.length > 0 ? composerLayoutToParts(input) : [];
  post({
    type: "send",
    text,
    ...(mentions.length > 0 ? { mentions } : {}),
    ...(parts.length > 0 ? { parts } : {}),
  });
  enterUserMessageLiveTail();
  clearComposer(input);
  if (session?.sessionId) {
    composerDraftBySession.set(session.sessionId, "");
  }
  resizeComposer(input);
});

stopButton.addEventListener("click", () => post({ type: "cancel" }));

function hideMentionMenu(): void {
  mentionMenu.classList.add("hidden");
  mentionResults = [];
  mentionActiveIndex = 0;
}

function hideCommandMenu(): void {
  commandMenu.classList.add("hidden");
  commandResults = [];
  commandActiveIndex = 0;
}

function scheduleComposerMenus(): void {
  const command = commandQueryAtCaret(input);
  if (command) {
    hideMentionMenu();
    hideAttachMenu();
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
  const command = commandQueryAtCaret(input);
  hideCommandMenu();
  if (!command) {
    return;
  }
  const replacement = document.createTextNode(`/${entry.name} `);
  command.range.deleteContents();
  command.range.insertNode(replacement);
  placeCaretAfter(replacement);
  input.focus();
  composerChanged();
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

function scheduleMentionSearch(): void {
  if (mentionSearchTimer) {
    clearTimeout(mentionSearchTimer);
  }
  mentionSearchTimer = setTimeout(() => {
    mentionSearchTimer = undefined;
    const mention = composerMentionQuery(input);
    if (!mention) {
      pendingMentionRange = undefined;
      hideMentionMenu();
      return;
    }
    pendingMentionRange = mention.range.cloneRange();
    mentionRequestId += 1;
    const requestId = mentionRequestId;
    const query = mention.query.trim();
    post({ type: "searchFiles", query, requestId });
  }, 80);
}

function mentionEntryPath(file: FileSearchEntry): string {
  return file.description.replace(/\\/g, "/");
}

/** Narrow the `@` query to a folder prefix (append `path/` after `@`). */
function narrowMentionToDirectory(file: FileSearchEntry): void {
  const mention = composerMentionQuery(input);
  if (!mention) {
    return;
  }
  applyMentionQueryText(input, mention.range, `@${mentionEntryPath(file)}/`);
  input.focus();
  scheduleMentionSearch();
}

function renderMentionResults(files: FileSearchEntry[]): void {
  mentionMenu.textContent = "";
  if (files.length === 0) {
    mentionMenu.classList.add("hidden");
    return;
  }
  files.forEach((file, index) => {
    const row = document.createElement("button");
    row.className = `mention-row${index === mentionActiveIndex ? " active" : ""}`;
    row.setAttribute("role", "option");
    const pathText = mentionEntryPath(file);
    row.innerHTML = `${renderFileIcon(file)}<span class="mention-row-main"><span class="mention-label">${escapeHtml(file.label)}</span><span class="mention-desc" title="${escapeHtml(pathText)}">${escapeHtml(pathText)}</span></span>`;
    row.addEventListener("mouseenter", () => {
      mentionActiveIndex = index;
      syncMentionActiveRow();
    });
    row.addEventListener("mousedown", (event) => {
      event.preventDefault();
      if (file.isDirectory) {
        narrowMentionToDirectory(file);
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
  scrollIntoViewIfSupported(rows[index] ?? null, { block: "nearest" });
}

function pickMention(file: FileSearchEntry): void {
  const range = composerMentionQuery(input)?.range.cloneRange();
  hideMentionMenu();
  pendingMentionRange = range;
  post({ type: "selectMention", path: file.path });
}

input.addEventListener("keydown", (event) => {
  if (isComposerUndoKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    if (applyComposerHistory(input, "undo")) {
      composerChanged();
    }
    return;
  }
  if (isComposerRedoKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    if (applyComposerHistory(input, "redo")) {
      composerChanged();
    }
    return;
  }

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
  if (commandOpen && event.key === "Enter" && !event.shiftKey && !event.isComposing && commandResults.length > 0) {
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
  if (mentionOpen && event.key === "Tab" && !event.isComposing && mentionResults.length > 0) {
    event.preventDefault();
    event.stopPropagation();
    const file = mentionResults[mentionActiveIndex];
    if (file?.isDirectory) {
      narrowMentionToDirectory(file);
    } else if (file) {
      pickMention(file);
    }
    return;
  }
  if (mentionOpen && event.key === "Enter" && !event.shiftKey && !event.isComposing && mentionResults.length > 0) {
    event.preventDefault();
    const file = mentionResults[mentionActiveIndex];
    if (file?.isDirectory) {
      narrowMentionToDirectory(file);
    } else if (file) {
      pickMention(file);
    }
    return;
  }
  if (mentionOpen && event.key === "Escape") {
    event.preventDefault();
    pendingMentionRange = undefined;
    hideMentionMenu();
    return;
  }
  if (event.key === "Enter" && event.shiftKey) {
    event.preventDefault();
    insertLineBreak(input);
    composerChanged();
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendButton.click();
  }
});

input.addEventListener("input", () => {
  composerChanged();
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
  const plain = event.clipboardData?.getData("text/plain");
  if (plain) {
    event.preventDefault();
    insertPlainText(input, plain);
    composerChanged();
  }
});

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
  closePlanMenu();
  sessionMenu.classList.toggle("hidden");
});
$("#newButton").addEventListener("click", () => post({ type: "newSession" }));
plansButton.addEventListener("click", (event) => {
  event.stopPropagation();
  const opening = planMenu.classList.contains("hidden");
  sessionMenu.classList.add("hidden");
  if (opening) {
    planSearchResults = undefined;
    planSearchInput.value = "";
    post({ type: "refreshPlanCatalog" });
    planMenu.classList.remove("hidden");
    plansButton.classList.add("active");
    requestAnimationFrame(() => planSearchInput.focus());
    renderPlanMenu();
  } else {
    closePlanMenu();
  }
});
planMenu.addEventListener("click", (event) => {
  event.stopPropagation();
});
planSearchInput.addEventListener("input", () => schedulePlanSearch());
sessionHomeSettings.addEventListener("click", () => post({ type: "openSettings" }));
$("#settingsButton").addEventListener("click", () => post({ type: "openSettings" }));

sessionTabsLeft.addEventListener("click", () => {
  sessionTabsElement.scrollBy({ left: -120, behavior: "smooth" });
});
sessionTabsRight.addEventListener("click", () => {
  sessionTabsElement.scrollBy({ left: 120, behavior: "smooth" });
});
sessionTabsElement.addEventListener("scroll", () => updateSessionTabsScrollButtons(), { passive: true });

document.addEventListener("click", (event) => {
  if (!sessionMenu.contains(event.target as Node) && !$("#sessionsButton").contains(event.target as Node)) {
    sessionMenu.classList.add("hidden");
  }
  if (!planMenu.contains(event.target as Node) && !plansButton.contains(event.target as Node)) {
    closePlanMenu();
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
  const planOpen = target.closest<HTMLElement>(".open-plan-uri[data-plan-uri]");
  if (planOpen?.dataset.planUri) {
    post({ type: "openPlanLink", planUri: planOpen.dataset.planUri });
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
  const interactButton = target.closest<HTMLElement>(".interact-btn[data-action]");
  if (interactButton?.dataset.action) {
    const item = interactButton.closest<HTMLElement>(".item[data-id]");
    if (item?.dataset.id) {
      postInteraction(item, interactButton.dataset.action);
    }
    return;
  }
  const anchor = target.closest<HTMLAnchorElement>("a[href]");
  if (anchor) {
    event.preventDefault();
    event.stopPropagation();
    const rawHref = anchor.getAttribute("href") ?? "";
    const fileTarget = parseMarkdownFileLinkHref(rawHref);
    if (fileTarget) {
      post({
        type: "openFile",
        path: fileTarget.path,
        ...(fileTarget.line ? { line: fileTarget.line } : {}),
        ...(fileTarget.endLine ? { endLine: fileTarget.endLine } : {}),
      });
      return;
    }
    if (/^https?:\/\//i.test(rawHref) || /^https?:\/\//i.test(anchor.href)) {
      post({ type: "openLink", href: anchor.href });
    }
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
      const sessionId = state.session.sessionId ?? null;
      setCompactChat(state.compactChat ?? false);
      openTabs = state.openTabs ?? [];
      renderOpenTabs(openTabs);
      renderSession(state.session);
      switchComposerSession(sessionId);
      renderContexts(state.contexts);
      transcriptSessionId = sessionId;
      transcriptHasOlder = state.transcript?.hasOlder ?? false;
      transcriptLoadingOlder = false;
      setTranscript(state.items);
      setBusy(state.busy);
      renderSessions(state.sessions);
      hostConnecting = state.connecting;
      hostSessionLoading = state.sessionLoading;
      if (state.planCatalog) {
        planCatalog = state.planCatalog;
      }
      updateSessionLayout();
      if (state.error) {
        refreshSessionLoaderOverlay(true);
        showError(state.error);
      } else {
        hideBanner();
        refreshSessionLoaderOverlay(false);
      }
      break;
    }
    case "planCatalog":
      planCatalog = message.catalog;
      if (isPlanMenuOpen()) {
        renderPlanMenu();
        if (planSearchInput.value.trim()) {
          schedulePlanSearch();
        }
      }
      break;
    case "planSearchResults": {
      const payload = message.payload;
      if (payload.requestId !== planSearchRequestId) {
        break;
      }
      planSearchResults = payload.results;
      if (isPlanMenuOpen()) {
        renderPlanMenu();
      }
      break;
    }
    case "session": {
      const nextSessionId = message.session.sessionId ?? null;
      switchComposerSession(nextSessionId);
      renderSession(message.session);
      if (nextSessionId !== transcriptSessionId) {
        transcriptSessionId = nextSessionId;
        setTranscript([]);
      }
      break;
    }
    case "item.add":
      if (!transcriptMatchesSession()) {
        break;
      }
      addItem(message.item, message.insertBeforeId);
      break;
    case "item.patch":
      if (!transcriptMatchesSession()) {
        break;
      }
      patchItem(message.id, message.patch);
      break;
    case "item.remove":
      if (!transcriptMatchesSession()) {
        break;
      }
      removeItem(message.id);
      break;
    case "item.delta": {
      if (!transcriptMatchesSession()) {
        break;
      }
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
      if (session?.sessionId && openTabs.length > 0) {
        openTabs = openTabs.map((tab) =>
          tab.sessionId === session?.sessionId ? { ...tab, busy: message.busy } : tab,
        );
        renderOpenTabs(openTabs);
      }
      break;
    case "contexts":
      renderContexts(message.contexts);
      break;
    case "sessions":
      renderSessions(message.sessions);
      break;
    case "sessionLoading":
      hostSessionLoading = message.active ? message.label : undefined;
      refreshSessionLoaderOverlay(false);
      break;
    case "transcript.prepend":
      transcriptHasOlder = message.hasOlder;
      transcriptLoadingOlder = false;
      if (message.items.length > 0) {
        prependTranscriptItems(message.items);
        resetUserMessageNav();
      }
      break;
    case "openTabs": {
      const known = new Set(message.tabs.map((tab) => tab.sessionId));
      for (const id of composerDraftBySession.keys()) {
        if (!known.has(id)) {
          composerDraftBySession.delete(id);
          attachmentBarBySession.delete(id);
        }
      }
      renderOpenTabs(message.tabs);
      break;
    }
    case "notice":
      if (message.level === "error") {
        refreshSessionLoaderOverlay(true);
        showError(message.text);
      } else {
        showBanner(message.text, "info");
      }
      break;
    case "error":
      refreshSessionLoaderOverlay(true);
      showError(message.text);
      break;
    case "cleared":
      transcriptSessionId = session?.sessionId ?? null;
      transcriptHasOlder = false;
      transcriptLoadingOlder = false;
      setTranscript([]);
      resetUserMessageNav();
      break;
    case "inlineMentionAdded": {
      const token = createComposerMentionToken(message.chip);
      input.focus();
      if (pendingMentionRange) {
        insertMentionToken(input, token, pendingMentionRange);
        pendingMentionRange = undefined;
      } else {
        input.appendChild(token);
        const spacer = document.createTextNode(" \u200b");
        token.after(spacer);
        placeCaretAfter(spacer);
      }
      composerChanged();
      break;
    }
    case "insertText":
      insertPlainText(input, message.text);
      composerChanged();
      input.focus();
      break;
    case "replaceInputRange":
      replaceTextRange(input, message.start, message.end, message.text);
      composerChanged();
      input.focus();
      break;
    case "fileSearchResults": {
      if (message.requestId !== mentionRequestId) {
        break;
      }
      mentionResults = message.files;
      mentionActiveIndex = 0;
      renderMentionResults(message.files);
      break;
    }
    case "fileBrowseResults": {
      if (message.requestId !== mentionRequestId) {
        break;
      }
      mentionResults = message.files;
      mentionActiveIndex = 0;
      renderMentionResults(message.files);
      break;
    }
  }
}

post({ type: "ready" });
resetUserMessageNav();
setBusy(false);
syncComposerEmptyState(input);
resizeComposer(input);
updateSessionLayout();
if (showIdleHome()) {
  sessionHomeRecentList.querySelector<HTMLButtonElement>(".session-home-list-row")?.focus();
} else {
  input.focus();
}
