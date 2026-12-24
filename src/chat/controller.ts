import * as vscode from "vscode";
import * as path from "node:path";
import { existsSync } from "node:fs";
import { AcpClient, SESSION_NEW_TIMEOUT_MS } from "../acp/client.ts";
import { RequestCancelledError, RpcError } from "../acp/jsonrpc.ts";
import type {
  ContentBlock,
  PlanEntry,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionInfo,
  SessionUpdateEnvelope,
  ToolCall,
  ToolCallUpdate,
} from "../acp/protocol.ts";
import { getConfig, workspaceCwd, workspaceSessionKey } from "../config.ts";
import { normalizeBrowseDirectory, pathRelativeToWorkspaceRoot, resolveAgentFilePath } from "../workspaceRoot.ts";
import {
  applyToolPatch,
  finalizeInterruptedToolItems,
  nextItemId,
  stringifyInput,
  type AssistantItem,
  type ChatItem,
  type ContextChip,
  type NoticeItem,
  type ModeSwitchItem,
  type PermissionItem,
  type PlanItem,
  type PlanLinkItem,
  type ThinkingItem,
  type ToolDiff,
  type UserItem,
  sanitizeUserMessageParts,
  userMessageAttachments,
} from "./items.ts";

import type {
  FileSearchEntry,
  HostMessage,
  OpenSessionTab,
  SessionEntry,
  SessionSummary,
  SessionUsage,
  ViewState,
  WebviewMessage,
} from "./protocol.ts";
import {
  fastToggleSupported,
  findAutoModelId,
  nonFastVariantAdvertised,
  resolveAdvertisedFastModel,
  withFastParam,
} from "./modelId.ts";
import { chipToPromptSection, diagnosticsChip, fileChip, selectionChip } from "./context.ts";
import { WORKSPACE_FILE_SEARCH_RESULT_LIMIT, filterWorkspaceEntries } from "./workspaceFileIndex.ts";
import {
  buildMentionSearchEntries,
  shouldListWorkspaceName,
  sortDirectoryListingEntries,
} from "./workspaceFileSearch.ts";
import { stripCursorHarnessMarkup } from "./transcriptSanitize.ts";
import { fetchCursorPlanUsage, readCursorSessionToken } from "../cursor/planUsage.ts";
import { fetchGrokPlanUsage } from "../cursor/grokUsage.ts";
import {
  backendLabel,
  commandsFromInitialize,
  displayModeName,
  loginCommand,
  parseAvailableCommands,
  resolveAdvertisedModeId,
  trustHint,
  type AgentBackend,
} from "../agentBackend.ts";
import { resolveAgentLaunch, type ResolvedLaunch } from "../agentLaunch.ts";
import { normalizePermissionOptions } from "../acp/permissionOptions.ts";
import { inferToolKind } from "../acp/toolKind.ts";
import {
  ASK_METHODS,
  CREATE_PLAN_METHODS,
  ELICIT_METHODS,
  EXIT_PLAN_METHODS,
  askQuestionResponse,
  createPlanResponse,
  elicitResponse,
  exitPlanResponse,
  parseAskQuestionRequest,
  parseCreatePlanRequest,
  parseElicitRequest,
  parseExitPlanRequest,
  type AskAnswer,
} from "../acp/interactions.ts";
import {
  inlineRetriableTransportError,
  isRetriableAgentTransportError,
  retriableAgentTransportHint,
} from "../cursor/retriableError.ts";
import { resolveFileIconView } from "../fileIcons.ts";
import {
  PERMISSION_GRANTS_STORAGE_KEY,
  agentOptionIdForGrant,
  augmentPermissionOptions,
  grantDecisionForChoice,
  lookupPermissionGrant,
  rememberPermissionGrantDecision,
  pickAllowOption,
  pickRejectOption,
  type PermissionGrantDecision,
  type PermissionGrantsStore,
} from "../permissionGrants.ts";
import {
  deletePersistedSessionSnapshot,
  readPersistedSessionSnapshot,
  writePersistedSessionSnapshot,
  type SessionSnapshot,
} from "./sessionHistoryStore.ts";
import {
  initialTranscriptUiOffset,
  olderTranscriptChunk,
  sliceTranscriptForUi,
} from "./transcriptUiWindow.ts";
import { contentText } from "../acp/contentHelpers.ts";
import { flattenSessionConfigOptions } from "../acp/sessionConfigHelpers.ts";
import { delayMs, errorMessage } from "../util/errors.ts";
import { placementForIncomingUserChunk } from "./transcriptOrder.ts";
import {
  isPlanMarkdownPath,
  isRecognizedPlanUri,
  normalizeTodoStatus,
  parsePlanFile,
  planDisplayTitle,
  type PlanTodo,
} from "../plans/planFileFormat.ts";
import { bindPlanSession, lookupPlanSession, lookupPlanUriForSession, unbindPlan, unbindPlansForSession } from "../plans/planBindings.ts";
import { resolveDeletablePlanPath } from "../plans/planDelete.ts";
import {
  choosePlanFileForSession,
  createPlanName,
  isCreatePlanTool,
  planPathFromCreatePlanOutput,
} from "../plans/createdPlanPath.ts";
import { resolvePlanSessionId } from "../plans/planSession.ts";
import type { PlanCatalogEntryView } from "./protocol.ts";
import {
  findGrokPlanForSession,
  homePlansDir,
  mergeRecentPlans,
  scanPlanCatalog,
  workspacePlansDir,
  type PlanCatalogEntry,
} from "../plans/planIndex.ts";
import * as nodeFs from "node:fs/promises";
import { searchPlanCatalog } from "../plans/planSearch.ts";
import type { PlanCatalogPayload } from "./protocol.ts";
import { openPlanInEditor } from "../plans/openPlan.ts";
import { openWorkspaceFile } from "./openWorkspaceFile.ts";
import {
  applyTodoSnapshotsToPlanFile,
  mergeTodoSnapshotsIntoDocument,
  parseCursorUpdateTodosNotification,
  parseTodosFromToolInput,
  snapshotsFromPlanEntries,
  type AcpTodoSnapshot,
} from "../plans/planTodoSync.ts";
import { modeLabelForId, parseSwitchModeInput } from "../plans/switchModeInput.ts";

type Sink = (message: HostMessage) => void | PromiseLike<boolean>;

const PERSIST_SNAPSHOT_DEBOUNCE_MS = 800;

const READ_ONLY_KINDS = new Set(["read", "search", "fetch", "think"]);

interface InteractionReply {
  action: string;
  answers?: AskAnswer[];
  feedback?: string;
  content?: Record<string, unknown>;
}

function newerTabUpdatedAt(a?: string, b?: string): string | undefined {
  if (!a) {
    return b;
  }
  if (!b) {
    return a;
  }
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function latestTranscriptActivityMs(items: ChatItem[]): number | undefined {
  let max: number | undefined;
  for (const item of items) {
    if (item.kind !== "user" && item.kind !== "assistant") {
      continue;
    }
    const at = item.at;
    if (typeof at === "number" && (max === undefined || at > max)) {
      max = at;
    }
  }
  return max;
}

/** ACP mode does not retry transport errors; the extension retries before surfacing them. */
const AGENT_TRANSPORT_RETRY_ATTEMPTS = 3;
const AGENT_TRANSPORT_RETRY_DELAY_MS = 1500;

/** If `session/load` is still winding down, do not block send for the full load RPC timeout. */
const SESSION_LOAD_DRAIN_ON_SEND_MS = 3_000;
/** No `session/update` for this long while a prompt RPC is open → cancel the turn. */
const SESSION_PROMPT_IDLE_TIMEOUT_MS = 10 * 60_000;
const TURN_WATCHDOG_TICK_MS = 15_000;
const PERMISSION_NUDGE_MS = 25_000;
const MODE_SWITCH_TIMEOUT_MS = 15_000;

/**
 * Owns the ACP connection, the current session and the transcript, and is the
 * single source of truth for every chat view (sidebar + editor panels).
 */
export class ChatController implements vscode.Disposable {
  private client: AcpClient | undefined;
  private backend: AgentBackend = "cursor";
  private launch: ResolvedLaunch | undefined;
  private connectPromise: Promise<boolean> | undefined;
  private sessionId: string | null = null;
  private title = "New chat";
  private mode = "";
  private modes: SessionSummary["modes"] = [];
  private model = "";
  private models: SessionSummary["models"] = [];
  /** Context window advertised on the current model, when the backend reports it. */
  private contextWindowTokens: number | undefined;
  /** Undefined when the current model has no `fast` parameter. */
  private fast: boolean | undefined;
  private configOptions: SessionConfigOption[] = [];
  private promptImages = false;
  private usage: SessionUsage | undefined;
  private planUsage: SessionUsage | undefined;
  private planUsageRefresh: ReturnType<typeof setInterval> | undefined;
  private planUsageInFlight = false;
  private items: ChatItem[] = [];
  private readonly itemById = new Map<string, ChatItem>();
  private readonly toolByCallId = new Map<string, string>();
  private contexts: ContextChip[] = [];
  private sessions: SessionEntry[] = [];
  private readonly openTabIds: string[] = [];
  private readonly tabMeta = new Map<
    string,
    {
      title: string;
      openedAt: number;
      updatedAt?: string;
      model?: string;
      mode?: string;
      usage?: SessionUsage;
      workspace?: string;
    }
  >();
  private readonly busyBySession = new Map<string, boolean>();
  private readonly sessionSnapshots = new Map<string, SessionSnapshot>();
  private sessionsListRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private connecting = false;
  private sessionLoading: string | undefined;
  private error: string | undefined;
  private activeAssistantId: string | undefined;
  /** Unsanitized stream buffer per transcript item (harness blocks stripped for display). */
  private readonly streamRawText = new Map<string, string>();
  /** Coalesced outbound `item.delta` chunks to reduce extension<->webview IPC churn. */
  private readonly pendingDeltas = new Map<string, string>();
  private deltaFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private activeThinkingId: string | undefined;
  private activeUserId: string | undefined;
  private pendingUserRaw: string | undefined;
  private readonly pendingPermissions = new Map<string, (optionId: string | null) => void>();
  private readonly pendingInteractions = new Map<string, (payload: InteractionReply | null) => void>();
  /** True between `session/cancel` and the end of that turn. */
  private cancelling = false;
  /** Settles when the in-flight `send()` turn leaves `promptWithTransportRetry`. */
  private promptIdle: Promise<void> = Promise.resolve();
  private readonly sinks = new Set<Sink>();
  private cancellation: vscode.CancellationTokenSource | undefined;
  /** Bumped on each `send`; stale prompt completions must not clear `busy` or show stop notices. */
  private sendGeneration = 0;
  private availableCommands: { name: string; description: string }[] = [];
  private webviewUriMapper: ((uri: vscode.Uri) => string) | undefined;
  private disposed = false;

  private readonly context: vscode.ExtensionContext;
  private readonly log: vscode.LogOutputChannel;
  private readonly shellOutputChannel: vscode.OutputChannel;
  private compactionSummaryPending = false;
  private readonly permissionGrants = new Map<string, PermissionGrantDecision>();
  private readonly persistSnapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** While `session/load` replays into memory, skip per-item webview posts (one `state` at end). */
  private transcriptReplayMuted = false;
  private sessionLoadPromise: Promise<void> | undefined;
  private sessionLoadCts: vscode.CancellationTokenSource | undefined;
  private turnWatchdogTimer: ReturnType<typeof setTimeout> | undefined;
  private turnLastActivityAt = 0;
  private turnStartedAt = 0;
  private turnLastLoggedMinute = 0;
  /** First full-transcript row visible in the webview (0 = entire transcript sent). */
  private readonly uiTranscriptOffset = new Map<string, number>();
  /** Sessions that completed `session/load` or `session/new` on the current agent connection. */
  private readonly agentSyncedSessionIds = new Set<string>();
  private planCatalog: PlanCatalogPayload = { recent: [] };
  private activePlanUri: string | undefined;
  private planTranscriptItemId: string | undefined;
  private planChatTodosCache: PlanTodo[] = [];
  /** Plan files already linked this session (avoid treating reads as new plans). */
  private readonly linkedPlanPaths = new Set<string>();
  private planTodoSyncQueue: Promise<void> = Promise.resolve();
  private planTodoSeed: Promise<void> = Promise.resolve();
  private readonly planBuildStateListeners = new Set<() => void>();

  constructor(context: vscode.ExtensionContext, log: vscode.LogOutputChannel) {
    this.context = context;
    this.loadPermissionGrants();
    this.log = log;
    this.shellOutputChannel = vscode.window.createOutputChannel("Grok Build — Shell");
    this.loadStoredOpenTabs();
    void this.refreshPlanCatalog();
    this.planUsageRefresh = setInterval(() => void this.refreshPlanUsage(), 5 * 60_000);
    void this.refreshPlanUsage();
  }

  /* ------------------------------ views --------------------------------- */

  /** Map extension resources to webview URLs (for file icon themes). */
  setWebviewUriMapper(mapper: (uri: vscode.Uri) => string): void {
    this.webviewUriMapper = mapper;
  }

  addSink(sink: Sink): vscode.Disposable {
    this.sinks.add(sink);
    sink({ type: "state", state: this.getState() });
    this.warmConnectionIfNeeded();
    return { dispose: () => this.sinks.delete(sink) };
  }

  /**
   * Start `cursor-agent acp` as soon as the workspace is open (not only when the
   * chat webview mounts) so a slow first `session/new` overlaps with other work.
   */
  warmConnectionIfNeeded(): void {
    if (this.disposed || !getConfig().autoConnect) {
      return;
    }
    if (!workspaceCwd()) {
      return;
    }
    if (this.client && this.sessionId) {
      return;
    }
    void this.ensureReady();
  }

  get extensionContext(): vscode.ExtensionContext {
    return this.context;
  }

  get currentSessionId(): string | null {
    return this.sessionId;
  }

  getState(): ViewState {
    const slice = this.transcriptSliceForUi();
    return {
      session: this.sessionSummary(),
      items: slice.items,
      ...(slice.meta ? { transcript: slice.meta } : {}),
      busy: this.busy,
      contexts: this.contexts,
      sessions: this.sessions,
      openTabs: this.buildOpenTabs(),
      connecting: this.connecting,
      compactChat: getConfig().compactChat,
      planCatalog: this.planCatalog,
      ...(this.sessionLoading ? { sessionLoading: this.sessionLoading } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  private async enrichCatalogEntries(entries: PlanCatalogEntry[]): Promise<PlanCatalogEntryView[]> {
    const views: PlanCatalogEntryView[] = [];
    for (const entry of entries) {
      const uri = vscode.Uri.file(entry.uri);
      let docSessionId: string | undefined;
      try {
        const raw = await vscode.workspace.fs.readFile(uri);
        const doc = parsePlanFile(Buffer.from(raw).toString("utf8"));
        docSessionId = doc.sessionId;
      } catch {
        // skip unreadable
      }
      const sessionId = resolvePlanSessionId(this.context, uri, docSessionId ? { sessionId: docSessionId } : undefined);
      views.push({
        uri: entry.uri,
        name: entry.name,
        mtimeMs: entry.mtimeMs,
        scope: entry.scope,
        ...(sessionId ? { sessionId } : {}),
      });
    }
    return views;
  }

  async refreshPlanCatalog(): Promise<void> {
    const scanned = await scanPlanCatalog(workspaceCwd());
    const recent = await this.enrichCatalogEntries(mergeRecentPlans(scanned.workspace, scanned.home));
    this.planCatalog = { recent };
    this.post({ type: "planCatalog", catalog: this.planCatalog });
  }

  async searchPlans(query: string, requestId: number): Promise<void> {
    const { results, query: normalized } = await searchPlanCatalog(query, workspaceCwd());
    const enriched = await this.enrichCatalogEntries(results);
    this.post({
      type: "planSearchResults",
      payload: { requestId, query: normalized, results: enriched },
    });
  }

  async startNewPlan(): Promise<void> {
    await this.newSession();
    await this.setMode("plan");
    this.postState();
  }

  async openPlanEditorOnly(planPath: string): Promise<void> {
    await openPlanInEditor(vscode.Uri.file(planPath), this.log);
  }

  async openPlanSessionByPath(planPath: string): Promise<void> {
    const uri = vscode.Uri.file(planPath);
    this.rememberActivePlan(uri);
    let docSessionId: string | undefined;
    try {
      const raw = await vscode.workspace.fs.readFile(uri);
      docSessionId = parsePlanFile(Buffer.from(raw).toString("utf8")).sessionId;
    } catch {
      // ignore
    }
    const sessionId = resolvePlanSessionId(this.context, uri, docSessionId ? { sessionId: docSessionId } : undefined);
    if (!sessionId) {
      void vscode.window.showInformationMessage(
        "Grok Build: 此计划尚未关联会话。请先在聊天中创建该计划或使用 Build 绑定会话。",
      );
      return;
    }
    await this.loadSession(sessionId, { forceReload: false });
    await this.setMode("plan");
    this.addContext(fileChip(uri));
    this.post({ type: "contexts", contexts: this.contexts });
    this.ensureOpenTabAfterPlanOpen();
    this.postState();
  }

  private ensureOpenTabAfterPlanOpen(): void {
    if (this.sessionId) {
      this.ensureOpenTab(this.sessionId, this.title);
      this.postOpenTabs();
    }
  }

  async submitBuildPlanPrompt(planUri: vscode.Uri, prompt: string): Promise<void> {
    this.rememberActivePlan(planUri);
    await this.send(prompt, [fileChip(planUri)]);
  }

  private async onPlanFileLinked(fsPath: string, created: boolean): Promise<void> {
    if (!isRecognizedPlanUri(fsPath) || !this.sessionId) {
      return;
    }
    const sessionId = this.sessionId;
    const uri = vscode.Uri.file(fsPath);
    await bindPlanSession(this.context, uri, sessionId);
    if (this.sessionId !== sessionId) {
      return;
    }
    this.rememberActivePlan(uri);
    void this.refreshPlanCatalog();
    if (!getConfig().autoOpenPlan) {
      if (created && !this.items.some((item) => item.kind === "plan")) {
        this.upsertPlanLink(uri);
      }
      return;
    }
    if (created) {
      await openPlanInEditor(uri);
    }
  }

  private upsertPlanLink(uri: vscode.Uri): void {
    const planUri = uri.toString();
    const existing = this.items.find((item): item is PlanLinkItem => item.kind === "plan_link");
    const base = path.basename(uri.fsPath);
    const title = base === "plan.md" ? "Plan" : base.replace(/\.plan\.md$/u, "");
    if (existing) {
      this.patchItem(existing.id, { planUri, title } as Partial<ChatItem>);
      return;
    }
    this.appendItem({
      kind: "plan_link",
      id: nextItemId("plan_link"),
      planUri,
      title,
      at: Date.now(),
    });
  }

  private storedToolForCall(call: { toolCallId?: string | null }): Extract<ChatItem, { kind: "tool" }> | undefined {
    const storedId = this.toolByCallId.get(String(call.toolCallId ?? ""));
    const stored = storedId ? this.itemById.get(storedId) : undefined;
    return stored?.kind === "tool" ? stored : undefined;
  }

  private toolIsCreatePlan(call: ToolCall | (ToolCallUpdate & { toolCallId: string })): boolean {
    const stored = this.storedToolForCall(call);
    return isCreatePlanTool({
      title: call.title ?? stored?.title,
      name: call.name ?? stored?.name,
      kind: call.kind ?? stored?.toolKind,
      rawInput: call.rawInput ?? stored?.input,
    });
  }

  private collectPlanPathsFromTool(call: ToolCall | (ToolCallUpdate & { toolCallId: string })): string[] {
    const paths = new Set<string>();
    const ingest = (value: unknown): void => {
      if (typeof value === "string" && isRecognizedPlanUri(value)) {
        paths.add(value);
      }
    };
    const createPlan = this.toolIsCreatePlan(call);
    ingest(call.rawInput && typeof call.rawInput === "object" ? (call.rawInput as { path?: string }).path : undefined);
    if (typeof call.rawInput === "string") {
      try {
        const parsed = JSON.parse(call.rawInput) as { path?: string };
        ingest(parsed.path);
      } catch {
        // ignore
      }
    }
    for (const location of call.locations ?? []) {
      ingest(location.path);
    }
    if (call.content) {
      for (const block of call.content as { type?: string; path?: string; content?: { text?: string } }[]) {
        if (block.type === "diff" && block.path) {
          ingest(block.path);
        }
        if (createPlan && block.type === "content" && typeof block.content?.text === "string") {
          ingest(planPathFromCreatePlanOutput(block.content.text));
        }
      }
    }
    if (createPlan) {
      ingest(planPathFromCreatePlanOutput(call.rawOutput));
      const stored = this.storedToolForCall(call);
      if (stored) {
        ingest(planPathFromCreatePlanOutput(stored.output));
      }
    }
    return [...paths];
  }

  /** Find a plan file named with this session's id when Create Plan output omitted the path. */
  // AI-assisted: locate the saved plan file for the current session on disk
  private async findPlanFileForSession(sessionId: string, planName?: string): Promise<string | undefined> {
    const dirs = [workspacePlansDir(workspaceCwd()), homePlansDir()].filter(
      (dir): dir is string => typeof dir === "string" && dir.length > 0,
    );
    const files: { path: string; mtimeMs: number }[] = [];
    for (const dir of dirs) {
      let names: string[];
      try {
        names = await nodeFs.readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith(".plan.md")) {
          continue;
        }
        const full = path.join(dir, name);
        try {
          const stat = await nodeFs.stat(full);
          if (stat.isFile()) {
            files.push({ path: full, mtimeMs: stat.mtimeMs });
          }
        } catch {
          // skip unreadable
        }
      }
    }
    const cursorPlan = choosePlanFileForSession(files, sessionId, planName);
    if (cursorPlan) {
      return cursorPlan;
    }
    return findGrokPlanForSession(sessionId);
  }

  // AI-assisted: link the plan file created by Create Plan even when its output has no path
  private async linkCreatePlanWithoutOutput(
    call: ToolCall | (ToolCallUpdate & { toolCallId: string }),
    sessionId: string,
  ): Promise<void> {
    const stored = this.storedToolForCall(call);
    const planName = createPlanName({
      title: call.title ?? stored?.title,
      rawInput: call.rawInput ?? stored?.input,
    });
    const planPath = await this.findPlanFileForSession(sessionId, planName);
    if (!planPath || this.sessionId !== sessionId) {
      return;
    }
    const created = !this.linkedPlanPaths.has(planPath);
    this.linkedPlanPaths.add(planPath);
    await this.onPlanFileLinked(planPath, created);
  }

  /** Recover the plan file for a restored transcript whose plan card has no planUri. */
  // AI-assisted: restore the open-plan link for plan cards saved without a plan file
  private async recoverPlanUriForRestoredItems(sessionId: string): Promise<void> {
    if (this.sessionId !== sessionId) {
      return;
    }
    const planItems = this.items.filter((item) => item.kind === "plan");
    if (planItems.length === 0 || planItems.every((item) => item.kind === "plan" && item.planUri)) {
      return;
    }
    if (lookupPlanUriForSession(this.context, sessionId)) {
      return;
    }
    let latest: Extract<ChatItem, { kind: "tool" }> | undefined;
    for (const item of this.items) {
      if (
        item.kind === "tool" &&
        item.status === "completed" &&
        isCreatePlanTool({ title: item.title, name: item.name, toolKind: item.toolKind, rawInput: item.input })
      ) {
        latest = item;
      }
    }
    if (!latest) {
      return;
    }
    let planPath = planPathFromCreatePlanOutput(latest.output);
    if (!planPath) {
      planPath = await this.findPlanFileForSession(
        sessionId,
        createPlanName({ title: latest.title, rawInput: latest.input }),
      );
    }
    if (!planPath || this.sessionId !== sessionId) {
      return;
    }
    if (this.items.some((item) => item.kind === "plan" && item.planUri)) {
      return;
    }
    const created = !this.linkedPlanPaths.has(planPath);
    this.linkedPlanPaths.add(planPath);
    await this.onPlanFileLinked(planPath, created);
  }

  private refreshLinkedPlanPathsFromTranscript(): void {
    this.linkedPlanPaths.clear();
    for (const item of this.items) {
      if (item.kind === "plan_link") {
        try {
          this.linkedPlanPaths.add(vscode.Uri.parse(item.planUri).fsPath);
        } catch {
          // ignore
        }
      }
    }
  }

  private planPathsWrittenByTool(call: ToolCall | (ToolCallUpdate & { toolCallId: string })): string[] {
    const paths = this.collectPlanPathsFromTool(call);
    if (paths.length === 0) {
      return [];
    }
    const kind = String(call.kind ?? "").toLowerCase();
    if (kind === "read" || kind === "search" || kind === "fetch") {
      return [];
    }
    if (kind === "edit" || kind === "write" || kind === "delete") {
      return paths;
    }
    const name = String(call.name ?? call.title ?? "").toLowerCase();
    if (this.toolIsCreatePlan(call) || /create_plan|createplan|write|strreplace|apply_patch|editnotebook/i.test(name)) {
      return paths;
    }
    if (call.content) {
      for (const block of call.content as { type?: string; path?: string; newText?: string }[]) {
        if (block.type === "diff" && block.path && isRecognizedPlanUri(block.path) && block.newText !== undefined) {
          return paths;
        }
      }
    }
    return [];
  }

  private shouldShowPlanTodosInChat(): boolean {
    if (this.mode === "plan") {
      return true;
    }
    if (this.activePlanUri) {
      return true;
    }
    if (this.sessionId && lookupPlanUriForSession(this.context, this.sessionId)) {
      return true;
    }
    if (this.items.some((item) => item.kind === "plan" || item.kind === "plan_link")) {
      return true;
    }
    for (const chip of this.contexts) {
      if (chip.path && isPlanMarkdownPath(chip.path)) {
        return true;
      }
    }
    return false;
  }

  private resetTranscriptUiWindow(sessionId: string, total: number): void {
    this.uiTranscriptOffset.set(sessionId, initialTranscriptUiOffset(total));
  }

  private transcriptSliceForUi(): ReturnType<typeof sliceTranscriptForUi> {
    const sessionId = this.sessionId;
    if (!sessionId) {
      return sliceTranscriptForUi(this.items, 0);
    }
    let offset = this.uiTranscriptOffset.get(sessionId);
    if (offset === undefined) {
      offset = initialTranscriptUiOffset(this.items.length);
      this.uiTranscriptOffset.set(sessionId, offset);
    }
    const slice = sliceTranscriptForUi(this.items, offset);
    if (slice.meta) {
      this.uiTranscriptOffset.set(sessionId, slice.meta.offset);
    }
    return slice;
  }

  private loadOlderTranscript(): void {
    const sessionId = this.sessionId;
    if (!sessionId) {
      return;
    }
    const offset = this.uiTranscriptOffset.get(sessionId) ?? initialTranscriptUiOffset(this.items.length);
    const older = olderTranscriptChunk(this.items, offset);
    if (!older) {
      this.post({ type: "transcript.prepend", items: [], hasOlder: false, offset: 0 });
      return;
    }
    this.uiTranscriptOffset.set(sessionId, older.newOffset);
    this.post({
      type: "transcript.prepend",
      items: older.chunk,
      hasOlder: older.hasOlder,
      offset: older.newOffset,
    });
  }

  private setSessionLoading(label: string | undefined): void {
    if (this.sessionLoading === label) {
      return;
    }
    this.sessionLoading = label;
    this.post({
      type: "sessionLoading",
      active: label !== undefined,
      ...(label ? { label } : {}),
    });
  }

  pushViewState(): void {
    this.post({ type: "state", state: this.getState() });
  }

  private sessionSummary(): SessionSummary {
    return {
      sessionId: this.sessionId,
      title: this.title,
      mode: this.mode,
      modes: this.modes,
      model: this.model,
      models: this.models,
      connected: Boolean(this.client && this.sessionId),
      ...(this.fastSupported() ? { fastSupported: true, fast: this.fast ?? false } : {}),
      ...(this.promptImages ? { promptImages: true } : {}),
      ...(this.availableCommands.length > 0 ? { slashCommands: [...this.availableCommands] } : {}),
      ...(this.displayUsage() ? { usage: this.displayUsage() } : {}),
    };
  }

  // AI-assisted: prefer plan quota so the composer usage bars keep plan and model-pool percentages
  private displayUsage(): SessionUsage | undefined {
    if (this.planUsage) {
      return this.planUsage;
    }
    return this.usage;
  }

  private async refreshPlanUsage(): Promise<void> {
    if (this.planUsageInFlight || this.disposed) {
      return;
    }
    this.planUsageInFlight = true;
    try {
      const result =
        this.backend === "grok"
          ? await fetchGrokPlanUsage(this.launch?.executable ?? getConfig().executable)
          : await fetchCursorPlanUsage();
      if (this.disposed) {
        return;
      }
      if (result.status === "ok") {
        const next = result.usage;
        if (
          !this.planUsage ||
          this.planUsage.used !== next.used ||
          this.planUsage.kind !== next.kind ||
          JSON.stringify(this.planUsage.planPools) !== JSON.stringify(next.planPools)
        ) {
          this.planUsage = next;
          this.patchSession();
        }
      } else if (result.status === "missing" && this.planUsage) {
        this.planUsage = undefined;
        this.patchSession();
      } else if (result.status === "error") {
        this.log.debug(`plan usage: ${result.message}`);
      }
    } catch (error) {
      this.log.debug(`plan usage fetch failed: ${errorMessage(error)}`);
    } finally {
      this.planUsageInFlight = false;
    }
  }

  private fastSupported(): boolean {
    return fastToggleSupported(this.model, this.models, this.hasFastConfigOption());
  }

  /** Product default: prefer standard (non-Fast) when the agent session starts on Fast. */
  private async ensureDefaultFastOff(): Promise<void> {
    if (this.fast !== true) {
      return;
    }
    await this.setFast(false);
  }

  private post(message: HostMessage): void {
    if (message.type !== "item.delta" && this.pendingDeltas.size > 0) {
      this.flushPendingDeltas();
    }
    if (this.transcriptReplayMuted && this.isTranscriptPost(message)) {
      return;
    }
    this.postImmediate(message);
  }

  private isTranscriptPost(message: HostMessage): boolean {
    return (
      message.type === "item.add" ||
      message.type === "item.patch" ||
      message.type === "item.remove" ||
      message.type === "item.delta" ||
      message.type === "cleared"
    );
  }

  private postImmediate(message: HostMessage): void {
    for (const sink of this.sinks) {
      try {
        const result = sink(message) as unknown;
        if (result && typeof (result as { then?: unknown }).then === "function") {
          (result as Promise<unknown>).then(undefined, (error: unknown) =>
            this.log.warn(`webview post failed for ${message.type}: ${String(error)}`),
          );
        }
      } catch (error) {
        this.log.warn(`chat sink failed: ${String(error)}`);
      }
    }
  }

  private queueDelta(id: string, text: string): void {
    if (!text) {
      return;
    }
    this.pendingDeltas.set(id, (this.pendingDeltas.get(id) ?? "") + text);
    if (!this.deltaFlushTimer) {
      this.deltaFlushTimer = setTimeout(() => {
        this.deltaFlushTimer = undefined;
        this.flushPendingDeltas();
      }, 16);
    }
  }

  private flushPendingDeltas(): void {
    if (this.deltaFlushTimer) {
      clearTimeout(this.deltaFlushTimer);
      this.deltaFlushTimer = undefined;
    }
    if (this.pendingDeltas.size === 0) {
      return;
    }
    const batch = [...this.pendingDeltas.entries()];
    this.pendingDeltas.clear();
    for (const [id, text] of batch) {
      this.postImmediate({ type: "item.delta", id, text });
    }
  }

  private clearPendingDeltas(): void {
    if (this.deltaFlushTimer) {
      clearTimeout(this.deltaFlushTimer);
      this.deltaFlushTimer = undefined;
    }
    this.pendingDeltas.clear();
  }

  private postState(): void {
    this.post({ type: "state", state: this.getState() });
  }

  onPlanBuildStateChange(listener: () => void): vscode.Disposable {
    this.planBuildStateListeners.add(listener);
    return new vscode.Disposable(() => this.planBuildStateListeners.delete(listener));
  }

  isPlanBuildBusy(planUri: vscode.Uri): boolean {
    const sessionId = lookupPlanSession(this.context, planUri);
    if (!sessionId) {
      return false;
    }
    return this.busyBySession.get(sessionId) ?? false;
  }

  private emitPlanBuildStateChange(): void {
    for (const listener of this.planBuildStateListeners) {
      listener();
    }
  }

  private setSessionBusyInMap(sessionId: string, busy: boolean): void {
    this.busyBySession.set(sessionId, busy);
    this.emitPlanBuildStateChange();
  }

  private setBusy(busy: boolean): void {
    const wasBusy = this.busy;
    if (this.sessionId) {
      this.setSessionBusyInMap(this.sessionId, busy);
    }
    if (this.busy === busy) {
      this.postOpenTabs();
      return;
    }
    this.busy = busy;
    if (wasBusy && !busy && this.sessionId) {
      this.touchTabUpdatedAt(this.sessionId);
    }
    this.post({ type: "busy", busy });
    this.postOpenTabs();
    void vscode.commands.executeCommand("setContext", "cursorAgent.busy", busy);
  }

  /* ---------------------------- connection ------------------------------ */

  private get sessionKey(): string {
    return `cursorAgent.lastSession:${workspaceSessionKey()}`;
  }

  private get openTabsKey(): string {
    return `cursorAgent.openTabs:${workspaceSessionKey()}`;
  }

  private loadStoredOpenTabs(): void {
    const stored = this.context.workspaceState.get<string[]>(this.openTabsKey);
    if (!stored?.length) {
      return;
    }
    for (const sessionId of stored) {
      if (typeof sessionId === "string" && sessionId.length > 0 && !this.openTabIds.includes(sessionId)) {
        this.openTabIds.push(sessionId);
        if (!this.tabMeta.has(sessionId)) {
          this.tabMeta.set(sessionId, {
            title: `Session ${sessionId.slice(0, 8)}`,
            openedAt: Date.now(),
            workspace: workspaceCwd(),
          });
        }
      }
    }
  }

  private persistOpenTabs(): void {
    void this.context.workspaceState.update(this.openTabsKey, [...this.openTabIds]);
  }

  private syncCurrentTabMeta(): void {
    const sessionId = this.sessionId;
    if (!sessionId) {
      return;
    }
    const existing = this.tabMeta.get(sessionId);
    this.tabMeta.set(sessionId, {
      title: this.title,
      openedAt: existing?.openedAt ?? Date.now(),
      ...(existing?.updatedAt ? { updatedAt: existing.updatedAt } : {}),
      model: this.model,
      mode: this.mode,
      ...(this.usage ? { usage: this.usage } : {}),
      workspace: workspaceCwd(),
    });
    this.setSessionBusyInMap(sessionId, this.busy);
  }

  /** Last user/assistant activity time shown in the session tab hover tooltip. */
  private touchTabUpdatedAt(sessionId: string, atMs: number = Date.now()): void {
    const iso = new Date(atMs).toISOString();
    const meta = this.tabMeta.get(sessionId);
    if (meta?.updatedAt && Date.parse(meta.updatedAt) >= atMs) {
      return;
    }
    if (sessionId === this.sessionId) {
      const existing = this.tabMeta.get(sessionId);
      this.tabMeta.set(sessionId, {
        title: this.title,
        openedAt: existing?.openedAt ?? Date.now(),
        updatedAt: iso,
        model: this.model,
        mode: this.mode,
        ...(this.usage ? { usage: this.usage } : {}),
        workspace: workspaceCwd(),
      });
      this.postOpenTabs();
      return;
    }
    if (!meta) {
      return;
    }
    this.tabMeta.set(sessionId, { ...meta, updatedAt: iso });
    this.postOpenTabs();
  }

  private ensureOpenTab(sessionId: string, title?: string): void {
    if (!this.openTabIds.includes(sessionId)) {
      this.openTabIds.push(sessionId);
      this.persistOpenTabs();
    }
    if (!this.tabMeta.has(sessionId)) {
      this.tabMeta.set(sessionId, {
        title: title ?? this.title,
        openedAt: Date.now(),
        workspace: workspaceCwd(),
      });
    }
  }

  private buildOpenTabs(): OpenSessionTab[] {
    const tabs: OpenSessionTab[] = [];
    for (const sessionId of this.openTabIds) {
      const meta = this.tabMeta.get(sessionId);
      const isActive = sessionId === this.sessionId;
      tabs.push({
        sessionId,
        title: isActive ? this.title : (meta?.title ?? `Session ${sessionId.slice(0, 8)}`),
        ...(meta?.updatedAt ? { updatedAt: meta.updatedAt } : {}),
        openedAt: meta?.openedAt,
        busy: this.busyBySession.get(sessionId) ?? false,
        ...(isActive && this.connecting ? { connecting: true } : {}),
        ...(isActive ? { model: this.model, mode: this.mode } : meta?.model ? { model: meta.model, mode: meta.mode } : {}),
        workspace: meta?.workspace ?? workspaceCwd(),
        ...(isActive && this.usage
          ? { usage: this.usage }
          : meta?.usage
            ? { usage: meta.usage }
            : {}),
      });
    }
    return tabs;
  }

  private postOpenTabs(): void {
    this.post({ type: "openTabs", tabs: this.buildOpenTabs() });
  }

  private rebuildTranscriptIndexes(): void {
    this.itemById.clear();
    this.toolByCallId.clear();
    for (const item of this.items) {
      this.itemById.set(item.id, item);
      if (item.kind === "tool") {
        this.toolByCallId.set(item.toolCallId, item.id);
      }
    }
  }

  private captureActiveSessionSnapshot(): void {
    if (!this.sessionId) {
      return;
    }
    this.sessionSnapshots.set(this.sessionId, {
      items: structuredClone(this.items),
      contexts: this.contexts.map((chip) => ({ ...chip })),
      title: this.title,
      mode: this.mode,
      modes: this.modes,
      model: this.model,
      models: this.models,
      fast: this.fast,
      usage: this.usage,
      configOptions: this.configOptions,
      availableCommands: this.availableCommands,
    });
    this.schedulePersistToDisk(this.sessionId);
  }

  private schedulePersistToDisk(sessionId: string): void {
    const prior = this.persistSnapshotTimers.get(sessionId);
    if (prior) {
      clearTimeout(prior);
    }
    const timer = setTimeout(() => {
      this.persistSnapshotTimers.delete(sessionId);
      void this.flushPersistSnapshot(sessionId);
    }, PERSIST_SNAPSHOT_DEBOUNCE_MS);
    this.persistSnapshotTimers.set(sessionId, timer);
  }

  private async flushPersistSnapshot(sessionId: string): Promise<void> {
    const snapshot = this.sessionSnapshots.get(sessionId);
    if (!snapshot) {
      return;
    }
    try {
      await writePersistedSessionSnapshot(this.context, workspaceSessionKey(), sessionId, snapshot);
    } catch (error) {
      this.log.warn(`could not persist session UI history: ${errorMessage(error)}`);
    }
  }

  private async cachedSnapshotFor(sessionId: string): Promise<SessionSnapshot | undefined> {
    const inMemory = this.sessionSnapshots.get(sessionId);
    if (inMemory) {
      return inMemory;
    }
    const fromDisk = await readPersistedSessionSnapshot(this.context, workspaceSessionKey(), sessionId);
    if (fromDisk) {
      this.sessionSnapshots.set(sessionId, fromDisk);
      return fromDisk;
    }
    return undefined;
  }

  /** Write in-memory transcript to extension storage, then paint the UI from that snapshot. */
  private async persistSnapshotAndActivateUi(
    sessionId: string,
    options: { warn?: boolean } = {},
  ): Promise<void> {
    this.captureActiveSessionSnapshot();
    const pending = this.persistSnapshotTimers.get(sessionId);
    if (pending) {
      clearTimeout(pending);
      this.persistSnapshotTimers.delete(sessionId);
    }
    await this.flushPersistSnapshot(sessionId);
    const snapshot = this.sessionSnapshots.get(sessionId);
    if (!snapshot) {
      return;
    }
    this.log.info(`UI history materialized for ${sessionId} (${snapshot.items.length} items)`);
    this.activateCachedSession(sessionId, snapshot, options);
  }

  private markAgentSessionSynced(sessionId: string): void {
    this.agentSyncedSessionIds.add(sessionId);
  }

  private activateCachedSession(
    sessionId: string,
    snapshot: SessionSnapshot,
    options: { warn?: boolean; sanitizeInterruptedTools?: boolean } = {},
  ): void {
    this.syncCurrentTabMeta();
    this.sessionId = sessionId;
    const cloned = structuredClone(snapshot.items);
    const restoredItems =
      options.sanitizeInterruptedTools === false ? cloned : finalizeInterruptedToolItems(cloned);
    this.resetTranscriptUiWindow(sessionId, restoredItems.length);
    this.items = restoredItems;
    this.rebuildTranscriptIndexes();
    this.contexts = snapshot.contexts.map((chip) => ({ ...chip }));
    this.title = snapshot.title;
    this.mode = snapshot.mode;
    this.modes = snapshot.modes;
    this.model = snapshot.model;
    this.models = snapshot.models;
    this.fast = snapshot.fast;
    this.usage = snapshot.usage;
    this.configOptions = snapshot.configOptions;
    this.availableCommands = snapshot.availableCommands;
    this.streamRawText.clear();
    this.clearPendingDeltas();
    this.activeAssistantId = undefined;
    this.activeThinkingId = undefined;
    this.activeUserId = undefined;
    this.pendingUserRaw = undefined;
    this.error = undefined;
    this.ensureOpenTab(sessionId);
    this.persistSession(sessionId);
    this.setBusy(this.busyBySession.get(sessionId) ?? false);
    const activityMs = latestTranscriptActivityMs(this.items);
    if (activityMs !== undefined) {
      this.touchTabUpdatedAt(sessionId, activityMs);
    } else {
      this.syncCurrentTabMeta();
    }
    this.postOpenTabs();
    this.postState();
    this.scheduleSessionsListRefresh();
    if (options.warn) {
      this.addNotice("warn", "Showing cached messages; the agent could not refresh this session.");
    }
    this.refreshLinkedPlanPathsFromTranscript();
    this.enrichPlanItemsWithBoundUri(sessionId);
    this.rebindPlanTodoState(sessionId);
    void this.replayStoredTodoUpdates(sessionId);
  }

  private cancelActiveSessionLoad(): void {
    this.sessionLoadCts?.cancel();
    this.sessionLoadCts = undefined;
  }

  private sessionSnapshotBeforeLoad(sessionId: string): SessionSnapshot | undefined {
    if (this.sessionId === sessionId && this.items.length > 0) {
      this.captureActiveSessionSnapshot();
    }
    return this.sessionSnapshots.get(sessionId);
  }

  private restoreSnapshotAfterAbortedLoad(sessionId: string, snapshot: SessionSnapshot | undefined): void {
    if (!snapshot) {
      return;
    }
    this.log.debug(`restoring transcript after aborted session/load for ${sessionId}`);
    this.activateCachedSession(sessionId, snapshot);
  }

  private async waitForSessionLoadIdle(maxWaitMs?: number): Promise<void> {
    const pending = this.sessionLoadPromise;
    if (!pending) {
      return;
    }
    if (maxWaitMs === undefined) {
      await pending.catch(() => undefined);
      return;
    }
    await Promise.race([pending.catch(() => undefined), delayMs(maxWaitMs)]);
  }

  private bumpTurnActivity(): void {
    this.turnLastActivityAt = Date.now();
  }

  private clearTurnWatchdog(): void {
    if (this.turnWatchdogTimer) {
      clearTimeout(this.turnWatchdogTimer);
      this.turnWatchdogTimer = undefined;
    }
  }

  private startTurnWatchdog(cancellation: vscode.CancellationTokenSource, generation: number): void {
    this.clearTurnWatchdog();
    const now = Date.now();
    this.turnStartedAt = now;
    this.turnLastActivityAt = now;
    this.turnLastLoggedMinute = 0;

    const tick = (): void => {
      if (this.sendGeneration !== generation || !this.busy) {
        this.clearTurnWatchdog();
        return;
      }
      if (this.pendingPermissions.size > 0) {
        this.bumpTurnActivity();
      }
      const elapsed = Date.now() - this.turnStartedAt;
      const idle = Date.now() - this.turnLastActivityAt;
      if (idle >= SESSION_PROMPT_IDLE_TIMEOUT_MS) {
        this.log.warn(`prompt idle for ${idle}ms; cancelling turn`);
        this.addNotice(
          "warn",
          "The agent stopped sending updates. Cancelled the stalled turn — try again, or use Stop and send a new message.",
        );
        cancellation.cancel();
        this.clearTurnWatchdog();
        return;
      }
      const minute = Math.floor(elapsed / 60_000);
      if (minute > this.turnLastLoggedMinute) {
        this.turnLastLoggedMinute = minute;
        this.log.info(`prompt still in progress (${minute}m)`);
      }
      this.turnWatchdogTimer = setTimeout(tick, TURN_WATCHDOG_TICK_MS);
      this.turnWatchdogTimer.unref?.();
    };

    this.turnWatchdogTimer = setTimeout(tick, TURN_WATCHDOG_TICK_MS);
    this.turnWatchdogTimer.unref?.();
  }

  private async switchToSession(
    sessionId: string,
    options: { silent?: boolean; forceReload?: boolean } = {},
  ): Promise<void> {
    if (sessionId === this.sessionId && !options.forceReload) {
      return;
    }
    this.captureActiveSessionSnapshot();
    if (
      !options.forceReload &&
      this.agentSyncedSessionIds.has(sessionId) &&
      this.sessionSnapshots.has(sessionId)
    ) {
      this.activateCachedSession(sessionId, this.sessionSnapshots.get(sessionId)!, {
        sanitizeInterruptedTools: false,
      });
      return;
    }
    await this.loadSessionInternal(sessionId, options);
  }

  /** Reopen persisted workspace tabs, or stay on the idle home when none are open. */
  private async openInitialSession(): Promise<void> {
    if (this.openTabIds.length === 0) {
      this.enterIdleHome();
      return;
    }
    const last = this.lastSessionId();
    const target =
      last && this.openTabIds.includes(last) ? last : this.openTabIds[this.openTabIds.length - 1]!;
    this.log.info(`reopening workspace tab session ${target}`);
    try {
      await this.loadSessionInternal(target, { silent: true });
    } catch (error) {
      this.log.warn(`could not open saved tab session ${target}: ${errorMessage(error)}`);
      const cached = await this.cachedSnapshotFor(target);
      if (cached) {
        this.log.info(
          `restored session ${target} from extension UI history (${cached.items.length} messages)`,
        );
        this.activateCachedSession(target, cached, { warn: true });
        return;
      }
      const preferredModel = await this.resolvePreferredModelForNewSession();
      await this.createSession(preferredModel);
    }
  }

  private lastSessionId(): string | undefined {
    const value = this.context.workspaceState.get<string>(this.sessionKey);
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }

  private persistSession(sessionId: string | null): void {
    void this.context.workspaceState.update(this.sessionKey, sessionId ?? undefined);
  }

  async ensureReady(forceReconnect = false): Promise<boolean> {
    if (forceReconnect) {
      this.disposeClient();
    }
    if (this.client) {
      return true;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.connecting = true;
    this.error = undefined;
    this.postState();
    this.post({ type: "session", session: this.sessionSummary() });
    this.post({ type: "notice", level: "info", text: "Starting agent…" });

    // Keep the UI honest when the CLI is slow or wedged: report progress, then
    // give up with a retryable error instead of spinning forever.
    const slowTimer = setTimeout(() => {
      if (this.connecting) {
        this.post({
          type: "notice",
          level: "warn",
          text: "Still waiting for the agent. Check Output → Grok Build for details.",
        });
      }
    }, 20_000);
    const giveUpTimer = setTimeout(() => {
      if (!this.connecting) {
        return;
      }
      this.log.error(`${backendLabel(this.backend)} did not respond within the connect deadline; giving up on this attempt`);
      this.disposeClient();
      this.connecting = false;
      this.fail(
        `${backendLabel(this.backend)} did not respond. Run \`${loginCommand(this.backend)}\` if you are not signed in, then retry. See Output → Grok Build.`,
      );
      this.postState();
    }, SESSION_NEW_TIMEOUT_MS + 90_000);

    this.connectPromise = this.connect().finally(() => {
      clearTimeout(slowTimer);
      clearTimeout(giveUpTimer);
      this.connecting = false;
      this.connectPromise = undefined;
      void this.refreshPlanUsage();
      this.postState();
    });
    return this.connectPromise;
  }

  private async connect(): Promise<boolean> {
    const cwd = workspaceCwd();
    if (!cwd) {
      this.fail("Open a folder before using the agent.");
      return false;
    }

    let lastMessage = "";
    let lastDiagnostics = "";
    let trustBlocked = false;

    for (let attempt = 1; attempt <= AGENT_TRANSPORT_RETRY_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        this.disposeClient();
        this.post({
          type: "notice",
          level: "info",
          text: `Connection issue — retrying (${attempt}/${AGENT_TRANSPORT_RETRY_ATTEMPTS})…`,
        });
        await delayMs(AGENT_TRANSPORT_RETRY_DELAY_MS * attempt);
      }

      const result = await this.connectOnce();
      if (result.ok) {
        this.error = undefined;
        return true;
      }
      lastMessage = result.message;
      lastDiagnostics = result.diagnostics;
      trustBlocked = result.trustBlocked;
      this.log.error(`agent startup failed (attempt ${attempt}): ${lastMessage}`);
      this.disposeClient();

      if (trustBlocked || attempt === AGENT_TRANSPORT_RETRY_ATTEMPTS) {
        break;
      }
      if (!this.isTransportFailure(lastMessage, lastDiagnostics)) {
        break;
      }
      this.log.warn(`transport error during connect; will retry: ${lastMessage}`);
    }

    if (trustBlocked) {
      this.fail(trustHint(this.backend));
    } else {
      const hint = await this.connectFailureHint(lastMessage, lastDiagnostics);
      this.fail(`Could not start the agent: ${lastMessage}.${hint}`);
    }
    return false;
  }

  private async connectOnce(): Promise<
    { ok: true } | { ok: false; message: string; diagnostics: string; trustBlocked: boolean }
  > {
    const config = getConfig();
    const cwd = workspaceCwd();
    if (!cwd) {
      return { ok: false, message: "Open a folder before using the agent.", diagnostics: "", trustBlocked: false };
    }

    const launch = await resolveAgentLaunch({
      executable: config.executable,
      acpArgs: config.acpArgs,
      trustWorkspace: config.trustWorkspace,
    });
    this.launch = launch;
    this.backend = launch.backend;
    this.log.info(`starting ${backendLabel(launch.backend)}: ${launch.executable} ${launch.args.join(" ")}`);
    const client = new AcpClient({
      command: launch.executable,
      args: launch.args,
      cwd,
      env: config.env,
      clientInfo: { name: "vscode-grok-build", version: extensionVersion(this.context) },
      log: (level, message) => this.log[level](`[acp] ${message}`),
      onDiagnostic: (line) => {
        if (!config.trustWorkspace && /trust/i.test(line)) {
          this.log.warn(`${backendLabel(this.backend)} is waiting for workspace trust: ${line}`);
          this.client?.dispose();
        }
      },
    });
    this.client = client;
    client.onSessionUpdate((envelope) => this.handleUpdate(envelope));
    client.onCursorUpdateTodos((params) => this.handleCursorUpdateTodos(params));
    client.onCursorNotice((method, params) => this.handleCursorNotice(method, params));
    client.onExit(() => this.handleAgentExit());
    client.setPermissionHandler((request) => this.askPermission(request));
    this.registerInteractionHandlers(client);

    try {
      this.post({ type: "notice", level: "info", text: `Starting ${backendLabel(this.backend)}…` });
      const init = await client.initialize();
      this.promptImages = Boolean(init.agentCapabilities?.promptCapabilities?.image);
      const initialCommands = commandsFromInitialize(init);
      if (initialCommands.length > 0) {
        this.availableCommands = initialCommands;
      }
      await this.authenticateIfNeeded(client, init);
      this.post({ type: "notice", level: "info", text: "Opening a Grok Build session…" });
      await this.openInitialSession();
      void this.refreshSessions();
      return { ok: true };
    } catch (error) {
      const message = errorMessage(error);
      const diagnostics = this.client?.diagnostics ?? "";
      return { ok: false, message, diagnostics, trustBlocked: /trust/i.test(diagnostics) };
    }
  }

  private isTransportFailure(message: string, diagnostics: string): boolean {
    return isRetriableAgentTransportError(message) || isRetriableAgentTransportError(diagnostics);
  }

  private handleAgentExit(): void {
    if (this.disposed) {
      return;
    }
    this.clearTurnWatchdog();
    this.disposeClient();
    this.setBusy(false);
    this.resolvePermissions(null);
    this.resolveInteractions(null);
    this.addNotice("warn", "The agent process exited. Send a message to restart it.");
    this.postState();
  }

  private disposeClient(): void {
    this.cancelActiveSessionLoad();
    this.sessionLoadPromise = undefined;
    this.agentSyncedSessionIds.clear();
    this.client?.dispose();
    this.client = undefined;
    this.sessionId = null;
    this.activeAssistantId = undefined;
    this.activeThinkingId = undefined;
    this.activeUserId = undefined;
    this.itemById.clear();
    this.toolByCallId.clear();
    this.sessionSinkReset();
  }

  private sessionSinkReset(): void {
    this.post({ type: "session", session: this.sessionSummary() });
  }

  private fail(message: string): void {
    this.error = message;
    this.post({ type: "error", text: message });
    this.addNotice("error", message);
    this.postState();
  }

  private async connectFailureHint(message: string, diagnostics: string): Promise<string> {
    if (this.isTransportFailure(message, diagnostics)) {
      const detail = diagnostics || message;
      return ` ${detail}${retriableAgentTransportHint(this.backend)}`;
    }
    if (diagnostics) {
      return ` ${backendLabel(this.backend)} said: ${diagnostics}`;
    }
    if (message.includes("session/new")) {
      return (
        " First session in this workspace can take several minutes while the agent indexes it;" +
        " keep waiting or check Output → Grok Build." +
        ` If startup never finishes, run \`${loginCommand(this.backend)}\`.`
      );
    }
    if (this.backend === "grok") {
      return " You may need to sign in: run `grok login`.";
    }
    const token = await readCursorSessionToken();
    if (!token) {
      return " You may need to sign in: run `cursor-agent login`.";
    }
    if (token.expiresAtMs !== null && token.expiresAtMs <= Date.now()) {
      return " Cursor login may have expired; run `cursor-agent login`.";
    }
    return "";
  }

  /* ------------------------------ sessions ------------------------------ */

  async newSession(): Promise<void> {
    if (!(await this.ensureReady())) {
      return;
    }
    const preferredModel = await this.resolvePreferredModelForNewSession();
    if (this.sessionId) {
      this.syncCurrentTabMeta();
    }
    try {
      await this.createSession(preferredModel);
      this.postState();
    } catch (error) {
      this.fail(`Could not create a session: ${errorMessage(error)}`);
    }
  }

  private async createSession(preferredModel?: string): Promise<void> {
    this.setSessionLoading("Creating session…");
    try {
      const client = this.client;
      const cwd = workspaceCwd();
      if (!client || !cwd) {
        throw new Error("agent is not connected");
      }
      this.log.info(`session/new requested (cwd: ${cwd})`);
      const started = Date.now();
      const response = await client.newSession(cwd);
      this.log.info(`session/new answered in ${Date.now() - started}ms`);
      this.resetTranscript();
      this.sessionId = response.sessionId;
      this.title = "New chat";
      this.usage = undefined;
      this.configOptions = [];
      this.applySessionState(response.modes, response.models, response.configOptions);
      this.ensureOpenTab(this.sessionId, this.title);
      this.setSessionBusyInMap(this.sessionId, false);
      this.persistSession(this.sessionId);
      this.log.info(`session ready: ${this.sessionId} (mode ${this.mode}, ${this.models.length} models)`);
      this.markAgentSessionSynced(this.sessionId);
      this.patchSession();
      this.postState();
      this.captureActiveSessionSnapshot();
      await this.applyConfiguredSessionDefaults({ newSession: true, preferredModel });
    } finally {
      this.setSessionLoading(undefined);
    }
  }

  // AI-assisted: inherit the active session model, else the last known session model, else Auto
  private async resolvePreferredModelForNewSession(): Promise<string | undefined> {
    if (this.sessionId && this.model.trim().length > 0) {
      return this.model;
    }
    return this.lastKnownSessionModelId();
  }

  private async lastKnownSessionModelId(): Promise<string | undefined> {
    const modelForSession = async (sessionId: string): Promise<string | undefined> => {
      const meta = this.tabMeta.get(sessionId);
      if (meta?.model) {
        return meta.model;
      }
      const snapshot = await this.cachedSnapshotFor(sessionId);
      return snapshot?.model;
    };

    const lastId = this.lastSessionId();
    if (lastId) {
      const model = await modelForSession(lastId);
      if (model) {
        return model;
      }
    }

    let latest: SessionEntry | undefined;
    for (const entry of this.sessions) {
      if (!latest) {
        latest = entry;
        continue;
      }
      const entryMs = entry.updatedAt ? Date.parse(entry.updatedAt) : 0;
      const latestMs = latest.updatedAt ? Date.parse(latest.updatedAt) : 0;
      if (entryMs >= latestMs) {
        latest = entry;
      }
    }
    if (latest) {
      const model = await modelForSession(latest.sessionId);
      if (model) {
        return model;
      }
    }

    if (this.openTabIds.length > 0) {
      const sessionId = this.openTabIds[this.openTabIds.length - 1]!;
      return modelForSession(sessionId);
    }

    return undefined;
  }

  private advertisedModelId(modelId: string | undefined): string | undefined {
    if (!modelId) {
      return undefined;
    }
    return this.models.some((model) => model.modelId === modelId) ? modelId : undefined;
  }

  /** Mode/model/Fast sync after session/new or load; safe to run in the background. */
  private async applyConfiguredSessionDefaults(
    options: { newSession?: boolean; preferredModel?: string } = {},
  ): Promise<void> {
    const sessionId = this.sessionId;
    try {
      const config = getConfig();
      const wantedMode = resolveAdvertisedModeId(config.mode, this.modes);
      if (wantedMode && wantedMode !== this.mode) {
        await this.setMode(wantedMode);
      }
      if (this.sessionId !== sessionId) {
        return;
      }
      if (config.model && this.models.some((model) => model.modelId === config.model)) {
        await this.setModel(config.model);
      } else if (options.newSession) {
        const target =
          this.advertisedModelId(options.preferredModel) ?? findAutoModelId(this.models);
        if (target && target !== this.model) {
          await this.setModel(target);
        }
      }
      if (this.sessionId !== sessionId) {
        return;
      }
      await this.ensureDefaultFastOff();
      this.patchSession();
      this.postState();
    } catch (error) {
      this.log.warn(`session defaults sync failed: ${errorMessage(error)}`);
    }
  }

  async loadSession(sessionId: string, options: { silent?: boolean; forceReload?: boolean } = {}): Promise<void> {
    if (!(await this.ensureReady())) {
      return;
    }
    await this.switchToSession(sessionId, options);
  }

  /**
   * Load a session on the current connection. Used by `connect()` too, which is
   * why it must never call `ensureReady()` (that would await `connect()` itself).
   */
  private async loadSessionInternal(
    sessionId: string,
    options: { silent?: boolean; background?: boolean } = {},
  ): Promise<void> {
    const work = this.runLoadSessionInternal(sessionId, options);
    this.sessionLoadPromise = work;
    try {
      await work;
    } finally {
      if (this.sessionLoadPromise === work) {
        this.sessionLoadPromise = undefined;
      }
    }
  }

  private async runLoadSessionInternal(
    sessionId: string,
    options: { silent?: boolean; background?: boolean },
  ): Promise<void> {
    const client = this.client;
    const cwd = workspaceCwd();
    if (!client || !cwd) {
      return;
    }
    if (!this.client?.initializeResult?.agentCapabilities?.loadSession) {
      if (!options.silent) {
        this.addNotice("warn", "This agent build does not support loading sessions.");
      }
      return;
    }

    this.cancelActiveSessionLoad();
    const loadToken = new vscode.CancellationTokenSource();
    this.sessionLoadCts = loadToken;

    const loadingLabel = options.silent ? "Restoring session…" : "Opening session…";
    if (!options.background) {
      this.setSessionLoading(loadingLabel);
    }

    let rollback: SessionSnapshot | undefined;
    try {
      rollback = this.sessionSnapshotBeforeLoad(sessionId);
      this.syncCurrentTabMeta();
      this.resetTranscript({ notifyWebview: false });
      this.sessionId = sessionId;
      this.ensureOpenTab(sessionId);
      this.persistSession(sessionId);
      this.post({ type: "session", session: this.sessionSummary() });
      this.postOpenTabs();
      let response: Awaited<ReturnType<AcpClient["loadSession"]>> | undefined;
      this.transcriptReplayMuted = true;
      try {
        response = await client.loadSession(sessionId, cwd, { token: loadToken.token });
      } catch (error) {
        this.transcriptReplayMuted = false;
        if (error instanceof RequestCancelledError) {
          this.restoreSnapshotAfterAbortedLoad(sessionId, rollback);
          return;
        }
        let resumed = false;
        if (client.initializeResult?.agentCapabilities?.sessionCapabilities?.resume) {
          try {
            this.transcriptReplayMuted = true;
            response = await client.resumeSession(sessionId, cwd, { token: loadToken.token });
            resumed = true;
          } catch (resumeError) {
            this.log.warn(`session/resume failed: ${errorMessage(resumeError)}`);
          } finally {
            this.transcriptReplayMuted = false;
          }
        }
        if (!resumed) {
          const cached = await this.cachedSnapshotFor(sessionId);
          if (cached) {
            if (options.background) {
              this.log.debug(`background session/load failed: ${errorMessage(error)}`);
              this.activateCachedSession(sessionId, cached);
            } else {
              this.log.warn(`session/load failed; using cached transcript: ${errorMessage(error)}`);
              this.activateCachedSession(sessionId, cached, { warn: true });
            }
            return;
          }
          throw error;
        }
      } finally {
        this.transcriptReplayMuted = false;
      }
      if (!response) {
        throw new Error("session/load did not return a session");
      }
      this.closeStreams();
      this.applySessionState(response.modes, response.models, response.configOptions);
      if (this.title === "New chat") {
        this.title = `Session ${sessionId.slice(0, 8)}`;
      }
      await this.persistSnapshotAndActivateUi(sessionId);
      this.markAgentSessionSynced(sessionId);
      this.enrichPlanItemsWithBoundUri(sessionId);
      this.rebindPlanTodoState(sessionId);
      void this.replayStoredTodoUpdates(sessionId);
      void this.applyConfiguredSessionDefaults();
      void this.refreshSessions();
    } finally {
      if (this.sessionLoadCts === loadToken) {
        this.sessionLoadCts = undefined;
      }
      loadToken.dispose();
      if (!options.background) {
        this.setSessionLoading(undefined);
      }
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const index = this.openTabIds.indexOf(sessionId);
    if (index < 0) {
      return;
    }
    if (this.client?.initializeResult?.agentCapabilities?.sessionCapabilities?.close) {
      void this.client.closeSession(sessionId).catch((error) => {
        this.log.debug(`session/close failed: ${errorMessage(error)}`);
      });
    }
    this.openTabIds.splice(index, 1);
    this.tabMeta.delete(sessionId);
    this.busyBySession.delete(sessionId);
    this.emitPlanBuildStateChange();
    this.sessionSnapshots.delete(sessionId);
    this.agentSyncedSessionIds.delete(sessionId);
    this.uiTranscriptOffset.delete(sessionId);
    const persistTimer = this.persistSnapshotTimers.get(sessionId);
    if (persistTimer) {
      clearTimeout(persistTimer);
      this.persistSnapshotTimers.delete(sessionId);
    }
    void deletePersistedSessionSnapshot(this.context, workspaceSessionKey(), sessionId);
    this.persistOpenTabs();
    // Update the tab strip immediately; do not wait on session/load RPC.
    this.postOpenTabs();
    if (this.sessionId !== sessionId) {
      return;
    }
    const nextId = this.openTabIds[index] ?? this.openTabIds[index - 1];
    if (nextId) {
      void this.switchToSession(nextId).catch((error) => {
        this.fail(`Could not switch session: ${errorMessage(error)}`);
      });
      return;
    }
    this.deactivateActiveSession();
  }

  private sessionDeleteSupported(): boolean {
    if (this.client?.initializeResult?.agentCapabilities?.sessionCapabilities?.delete) {
      return true;
    }
    return this.backend === "grok";
  }

  private async knownSessionForDelete(sessionId: string): Promise<SessionEntry | undefined> {
    const fromList = this.sessions.find((entry) => entry.sessionId === sessionId);
    if (fromList) {
      return fromList;
    }
    if (this.openTabIds.includes(sessionId)) {
      const meta = this.tabMeta.get(sessionId);
      return { sessionId, title: meta?.title || `Session ${sessionId.slice(0, 8)}` };
    }
    await this.refreshSessions();
    return this.sessions.find((entry) => entry.sessionId === sessionId);
  }

  /** Permanently remove a saved session from the agent history list. */
  // AI-assisted: confirm, close an open tab, then delete through ACP or Grok's extension method
  async deleteSavedSession(sessionId: string): Promise<void> {
    if (!sessionId) {
      return;
    }
    const entry = await this.knownSessionForDelete(sessionId);
    if (!entry) {
      void vscode.window.showWarningMessage("Grok Build: 找不到要删除的会话。");
      return;
    }
    if (!this.client || !this.sessionDeleteSupported()) {
      void vscode.window.showWarningMessage("Grok Build: 当前代理不支持删除历史会话。");
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `删除会话「${entry.title}」？这会永久删除该会话历史。`,
      { modal: true },
      "删除",
    );
    if (choice !== "删除") {
      return;
    }
    if (this.openTabIds.includes(sessionId)) {
      await this.closeSession(sessionId);
    }
    try {
      if (this.client.initializeResult?.agentCapabilities?.sessionCapabilities?.delete) {
        await this.client.deleteSession(sessionId);
      } else {
        await this.client.deleteGrokSession(sessionId);
      }
    } catch (error) {
      if (!(error instanceof RpcError && error.code === -32002)) {
        this.log.warn(`session delete failed: ${errorMessage(error)}`);
        void vscode.window.showWarningMessage(`Grok Build: 无法删除会话（${errorMessage(error)}）。`);
        return;
      }
    }
    await deletePersistedSessionSnapshot(this.context, workspaceSessionKey(), sessionId);
    await unbindPlansForSession(this.context, sessionId);
    this.sessions = this.sessions.filter((item) => item.sessionId !== sessionId);
    this.post({ type: "sessions", sessions: this.sessions });
    await this.refreshSessions();
    await this.refreshPlanCatalog();
  }

  private async closePlanEditorTabs(planPath: string): Promise<void> {
    const target = path.normalize(planPath);
    const tabs: (typeof vscode.window.tabGroups.all)[number]["tabs"][number][] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = tabInputUri(tab.input);
        if (uri?.scheme === "file" && path.normalize(uri.fsPath) === target) {
          tabs.push(tab);
        }
      }
    }
    if (tabs.length > 0 && typeof vscode.window.tabGroups.close === "function") {
      await vscode.window.tabGroups.close(tabs);
    }
  }

  /** Delete a catalog plan file after path checks and confirmation. */
  // AI-assisted: delete only recognized plan files that stay inside the catalog directories
  async deletePlanFile(planPath: string): Promise<void> {
    const resolved = await resolveDeletablePlanPath(planPath, workspaceCwd());
    if (!resolved) {
      void vscode.window.showWarningMessage("Grok Build: 无法删除该计划文件。");
      return;
    }
    let title = path.basename(resolved);
    try {
      const raw = await nodeFs.readFile(resolved, "utf8");
      title = planDisplayTitle(parsePlanFile(raw, title.replace(/\.plan\.md$/u, ""))) || title;
    } catch {
      // keep the file name
    }
    const choice = await vscode.window.showWarningMessage(
      `删除计划「${title}」？这会永久删除该计划文件。`,
      { modal: true },
      "删除",
    );
    if (choice !== "删除") {
      return;
    }
    try {
      await nodeFs.unlink(resolved);
    } catch (error) {
      this.log.warn(`plan delete failed: ${errorMessage(error)}`);
      void vscode.window.showWarningMessage(`Grok Build: 无法删除计划（${errorMessage(error)}）。`);
      return;
    }
    const uri = vscode.Uri.file(resolved);
    await unbindPlan(this.context, uri);
    if (this.activePlanUri === uri.toString()) {
      this.activePlanUri = undefined;
    }
    await this.closePlanEditorTabs(resolved);
    await this.refreshPlanCatalog();
  }

  /** No open tabs — clear the chat surface without calling `session/new`. */
  private deactivateActiveSession(): void {
    this.enterIdleHome();
  }

  /** Connected agent with no open session tab: show the idle home in the webview. */
  private enterIdleHome(): void {
    this.sessionId = null;
    this.title = "New chat";
    this.usage = undefined;
    this.resolvePermissions(null);
    this.resolveInteractions(null);
    this.resetTranscript();
    this.setBusy(false);
    this.persistSession(null);
    this.setSessionLoading(undefined);
    this.post({ type: "session", session: this.sessionSummary() });
    this.postState();
    void this.refreshSessions();
    void this.refreshPlanUsage();
  }

  async pickSession(): Promise<void> {
    if (!(await this.ensureReady())) {
      return;
    }
    const sessions = await this.refreshSessions();
    if (sessions.length === 0) {
      void vscode.window.showInformationMessage("Grok Build: no saved sessions for this workspace yet.");
      return;
    }
    const picked = await vscode.window.showQuickPick(
      sessions.map((session) => ({
        label: session.title || `Session ${session.sessionId.slice(0, 8)}`,
        description: session.updatedAt ? new Date(session.updatedAt).toLocaleString() : undefined,
        detail: session.sessionId,
        session,
      })),
      { title: "Resume a Grok Build session", placeHolder: "Select a session to load" },
    );
    if (!picked) {
      return;
    }
    try {
      await this.loadSession(picked.session.sessionId);
    } catch (error) {
      this.fail(`Could not load session: ${errorMessage(error)}`);
    }
  }

  /** Refresh agent session titles without blocking tab switches (coalesced). */
  private scheduleSessionsListRefresh(): void {
    if (this.sessionsListRefreshTimer) {
      return;
    }
    this.sessionsListRefreshTimer = setTimeout(() => {
      this.sessionsListRefreshTimer = undefined;
      void this.refreshSessions();
    }, 600);
  }

  /** Keep tab labels in sync with agent `session/list` titles (history menu source of truth). */
  private mergeTitlesFromSessionList(entries: SessionEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      const title = entry.title.trim();
      if (!title) {
        continue;
      }
      if (entry.sessionId === this.sessionId && this.title !== title) {
        this.title = title;
        changed = true;
      }
      if (!this.openTabIds.includes(entry.sessionId) && !this.tabMeta.has(entry.sessionId)) {
        continue;
      }
      const meta = this.tabMeta.get(entry.sessionId);
      const updatedAt = newerTabUpdatedAt(meta?.updatedAt, entry.updatedAt);
      if (meta?.title === title && updatedAt === meta?.updatedAt) {
        continue;
      }
      this.tabMeta.set(entry.sessionId, {
        title,
        openedAt: meta?.openedAt ?? Date.now(),
        ...(updatedAt ? { updatedAt } : {}),
        ...(meta?.model ? { model: meta.model, mode: meta.mode } : {}),
        ...(meta?.usage ? { usage: meta.usage } : {}),
        workspace: meta?.workspace ?? workspaceCwd(),
      });
      changed = true;
    }
    if (!changed) {
      return;
    }
    this.syncCurrentTabMeta();
    this.postOpenTabs();
    if (this.sessionId) {
      this.patchSession();
    }
    this.captureActiveSessionSnapshot();
  }

  async refreshSessions(): Promise<SessionEntry[]> {
    const client = this.client;
    const cwd = workspaceCwd();
    if (!client || !cwd) {
      return this.sessions;
    }
    try {
      const infos: SessionInfo[] = await client.listSessions(cwd);
      this.sessions = infos
        .filter((info) => info.sessionId)
        .map((info) => ({
          sessionId: info.sessionId,
          title: info.title || `Session ${info.sessionId.slice(0, 8)}`,
          ...(info.updatedAt ? { updatedAt: info.updatedAt } : {}),
        }));
      this.mergeTitlesFromSessionList(this.sessions);
      this.post({ type: "sessions", sessions: this.sessions });
    } catch (error) {
      this.log.warn(`session/list failed: ${errorMessage(error)}`);
    }
    return this.sessions;
  }

  private applySessionState(
    modes: { currentModeId: string; availableModes: { id: string; name: string; description?: string | null }[] } | undefined,
    models:
      | {
          currentModelId: string;
          availableModels: { modelId: string; name: string; _meta?: { totalContextTokens?: unknown } }[];
        }
      | undefined,
    configOptions: SessionConfigOption[] | undefined,
  ): void {
    if (modes) {
      this.mode = modes.currentModeId;
        this.modes = modes.availableModes.map((mode) => ({
        id: mode.id,
        name: displayModeName(mode),
        ...(mode.description ? { description: mode.description } : {}),
      }));
    }
    if (models) {
      this.model = models.currentModelId;
      this.models = models.availableModels.map((model) => ({ modelId: model.modelId, name: model.name }));
      const current = models.availableModels.find((model) => model.modelId === models.currentModelId);
      const tokens = current?._meta?.totalContextTokens;
      this.contextWindowTokens = typeof tokens === "number" && tokens > 0 ? tokens : this.contextWindowTokens;
    }
    this.applyConfigOptions(configOptions);
    this.syncFast();
  }

  private mergeConfigOptions(configOptions: SessionConfigOption[] | undefined): void {
    for (const option of configOptions ?? []) {
      const index = this.configOptions.findIndex((entry) => entry.id === option.id);
      if (index >= 0) {
        this.configOptions[index] = option;
      } else {
        this.configOptions.push(option);
      }
    }
  }

  private applyConfigOptions(configOptions: SessionConfigOption[] | undefined): void {
    this.mergeConfigOptions(configOptions);
    for (const option of configOptions ?? []) {
      if (option.type !== "select" || typeof option.currentValue !== "string") {
        continue;
      }
      const values = flattenSessionConfigOptions(option).map((value) => value.value);
      if (option.id === "mode" || option.category === "mode") {
        this.mode = option.currentValue;
        this.modes = flattenSessionConfigOptions(option).map((value) => ({
          id: value.value,
          name: value.name,
          ...(value.description ? { description: value.description } : {}),
        }));
      } else if (option.id === "model" || option.category === "model") {
        this.model = option.currentValue;
        this.models = flattenSessionConfigOptions(option).map((value) => ({
          modelId: value.value,
          name: value.name,
        }));
        this.syncFast();
      }
      if (values.length === 0) {
        continue;
      }
    }
    this.syncFast();
  }

  private patchSession(): void {
    this.syncCurrentTabMeta();
    this.post({ type: "session", session: this.sessionSummary() });
  }

  async setMode(modeId: string): Promise<void> {
    const client = this.client;
    if (!client || !this.sessionId) {
      return;
    }
    const resolved = resolveAdvertisedModeId(modeId, this.modes) ?? modeId;
    const previous = this.mode;
    this.mode = resolved;
    modeId = resolved;
    this.patchSession();
    try {
      await client.setMode(this.sessionId, modeId);
    } catch (error) {
      this.mode = previous;
      this.patchSession();
      this.addNotice("error", `Could not switch mode: ${errorMessage(error)}`);
    }
  }

  private hasFastConfigOption(): boolean {
    return this.configOptions.some((option) => option.id === "fast" || option.category === "fast");
  }

  private fastConfigOption(): SessionConfigOption | undefined {
    return this.configOptions.find((option) => option.id === "fast" || option.category === "fast");
  }

  private syncFast(): void {
    const fastOption = this.configOptions.find((option) => option.id === "fast");
    if (fastOption) {
      const value = fastOption.currentValue;
      if (value === true || value === "true") {
        this.fast = true;
        return;
      }
      if (value === false || value === "false") {
        this.fast = false;
        return;
      }
    }
    const match = /fast=(true|false)/.exec(this.model);
    this.fast = match ? match[1] === "true" : undefined;
  }

  private async trySetFastViaConfig(client: AcpClient, sessionId: string, enabled: boolean): Promise<boolean> {
    const option = this.fastConfigOption();
    if (!option) {
      return false;
    }
    const attempts: Array<string | boolean> = [enabled ? "true" : "false", enabled];
    for (const value of attempts) {
      try {
        const options = await client.setConfigOption(sessionId, option.id, value);
        this.mergeConfigOptions(options);
        this.applyConfigOptions(options);
        this.syncFast();
        return true;
      } catch (error) {
        this.log.debug(`set_config_option fast=${String(value)} failed: ${errorMessage(error)}`);
      }
    }
    return false;
  }

  private fastSwitchError(enabled: boolean, error: unknown): string {
    if (error instanceof RpcError && error.code === -32602 && !enabled) {
      if (!nonFastVariantAdvertised(this.model, this.models) && !this.hasFastConfigOption()) {
        return (
          `Could not turn off Fast: this ${backendLabel(this.backend)} build only advertises Fast model variants over ACP. ` +
          "Try a newer CLI, or use parameterizedModelPicker with a separate fast config option."
        );
      }
    }
    if (error instanceof RpcError && error.code === -32602) {
      return `Could not switch speed: ${backendLabel(this.backend)} rejected the request (Invalid params). The CLI may not support changing Fast for this model.`;
    }
    return `Could not switch speed: ${errorMessage(error)}`;
  }

  async setFast(enabled: boolean): Promise<void> {
    if (!this.fastSupported()) {
      return;
    }
    if (!enabled && !nonFastVariantAdvertised(this.model, this.models) && !this.hasFastConfigOption()) {
      this.addNotice(
        "warn",
        `This session's model list has no non-Fast variant. ${backendLabel(this.backend)} may only expose Fast over ACP for this model.`,
      );
      return;
    }
    const client = this.client;
    if (!client || !this.sessionId) {
      return;
    }
    const previousModel = this.model;
    const previousFast = this.fast;
    this.fast = enabled;
    this.patchSession();

    const revert = (): void => {
      this.model = previousModel;
      this.syncFast();
      this.patchSession();
    };

    if (await this.trySetFastViaConfig(client, this.sessionId, enabled)) {
      const advertised = resolveAdvertisedFastModel(previousModel, this.models, enabled);
      if (advertised) {
        this.model = advertised;
      } else if (/fast=(true|false)/.test(this.model)) {
        this.model = withFastParam(this.model, enabled);
      }
      this.fast = enabled;
      this.patchSession();
      return;
    }

    const advertised = resolveAdvertisedFastModel(this.model, this.models, enabled);
    const next = advertised ?? ( /fast=(true|false)/.test(this.model) ? withFastParam(this.model, enabled) : undefined );
    if (!next) {
      if (await this.trySetFastViaConfig(client, this.sessionId, enabled)) {
        this.patchSession();
        return;
      }
      this.fast = previousFast;
      this.patchSession();
      this.addNotice(
        "warn",
        enabled
          ? "No Fast variant is available for this model in the current session."
          : this.fastSwitchError(false, new RpcError(-32602, "Invalid params")),
      );
      return;
    }
    if (next === this.model && Boolean(this.fast) === enabled) {
      return;
    }
    this.model = next;
    this.syncFast();
    this.patchSession();
    try {
      await client.setModel(this.sessionId, next);
    } catch (error) {
      if (await this.trySetFastViaConfig(client, this.sessionId, enabled)) {
        const advertised = resolveAdvertisedFastModel(previousModel, this.models, enabled);
        if (advertised) {
          this.model = advertised;
        }
        this.fast = enabled;
        this.patchSession();
        return;
      }
      revert();
      this.addNotice("error", this.fastSwitchError(enabled, error));
    }
  }

  async setModel(modelId: string): Promise<void> {
    const client = this.client;
    if (!client || !this.sessionId) {
      return;
    }
    const previous = this.model;
    // Keep the user's Fast preference across model switches when supported.
    const desiredFast = this.fast;
    let next = modelId;
    if (desiredFast !== undefined) {
      const resolved = resolveAdvertisedFastModel(modelId, this.models, desiredFast);
      if (resolved) {
        next = resolved;
      } else if (/fast=(true|false)/.test(modelId)) {
        next = withFastParam(modelId, desiredFast);
      } else {
        this.fast = undefined;
        next = modelId;
      }
    }
    this.model = next;
    this.syncFast();
    this.patchSession();
    try {
      await client.setModel(this.sessionId, next);
    } catch (error) {
      try {
        const options = await client.setConfigOption(this.sessionId, "model", next);
        this.applyConfigOptions(options);
        this.patchSession();
      } catch {
        this.model = previous;
        this.syncFast();
        this.patchSession();
        this.addNotice("error", `Could not switch model: ${errorMessage(error)}`);
      }
    }
  }

  /* ------------------------------- prompt ------------------------------- */

  async send(text: string, inlineMentions: ContextChip[] = [], rawParts?: unknown): Promise<void> {
    const prompt = text.trim();
    if (prompt.length === 0 && inlineMentions.length === 0 && this.contexts.length === 0) {
      return;
    }
    if (!(await this.ensureReady())) {
      return;
    }
    this.cancelActiveSessionLoad();
    await this.waitForSessionLoadIdle(SESSION_LOAD_DRAIN_ON_SEND_MS);
    const client = this.client;
    if (!client) {
      return;
    }
    if (!this.sessionId) {
      try {
        const preferredModel = await this.resolvePreferredModelForNewSession();
        await this.createSession(preferredModel);
      } catch (error) {
        this.fail(`Could not create a session: ${errorMessage(error)}`);
        return;
      }
    }
    const sessionId = this.sessionId;
    if (!sessionId) {
      return;
    }
    this.ensureOpenTab(sessionId, this.title);

    const attachmentChips = this.contexts;
    this.contexts = [];
    this.post({ type: "contexts", contexts: this.contexts });
    this.captureActiveSessionSnapshot();
    const chips = [...attachmentChips, ...inlineMentions];
    // AI-assisted: keep attach-bar chips on the bubble top and inline @ files in composer order
    const parts = sanitizeUserMessageParts(rawParts);
    const displayChips = parts ? attachmentChips : chips;

    const userItem: UserItem = {
      kind: "user",
      id: nextItemId("user"),
      text: prompt,
      contexts: userMessageAttachments(displayChips),
      ...(parts ? { parts } : {}),
      at: Date.now(),
    };
    this.appendItem(userItem);
    this.touchTabUpdatedAt(sessionId);

    if (this.title === "New chat") {
      this.title = prompt.length > 60 ? `${prompt.slice(0, 57)}…` : prompt;
      this.patchSession();
    }

    const generation = ++this.sendGeneration;
    if (this.busy) {
      // Stop the in-flight turn before the replacement prompt. A permission
      // request can reach the client after the follow-up is queued, so keep
      // answering those requests as cancelled until the previous turn ends.
      // AI-assisted: follow-up waits until the superseded permission is cancelled.
      const previousTurn = this.promptIdle;
      this.cancelling = true;
      this.supersedeBlockingRequests();
      try {
        await client.cancel(sessionId);
      } catch (error) {
        this.log.debug(`follow-up cancel failed: ${errorMessage(error)}`);
      }
      await Promise.race([previousTurn, delayMs(2000)]);
      this.cancellation?.cancel();
    }
    this.cancelling = false;
    let releaseTurn: () => void = () => undefined;
    this.promptIdle = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    this.closeStreams();
    this.setBusy(true);
    const cancellation = new vscode.CancellationTokenSource();
    this.cancellation = cancellation;
    const blocks = this.buildBlocks(prompt, chips);
    this.startTurnWatchdog(cancellation, generation);
    try {
      await this.promptWithTransportRetry(sessionId, blocks, cancellation.token, generation);
    } finally {
      this.clearTurnWatchdog();
      if (this.cancellation === cancellation) {
        this.cancellation = undefined;
      }
      cancellation.dispose();
      if (this.sendGeneration === generation) {
        this.setSessionBusyInMap(sessionId, false);
        this.syncCurrentTabMeta();
        this.postOpenTabs();
        if (this.sessionId === sessionId) {
          this.setBusy(false);
        }
        this.persistSession(this.sessionId);
        this.captureActiveSessionSnapshot();
        this.postState();
      }
      releaseTurn();
    }
  }

  private async promptWithTransportRetry(
    _sessionId: string,
    blocks: ContentBlock[],
    token: vscode.CancellationToken,
    generation: number,
  ): Promise<void> {
    for (let attempt = 1; attempt <= AGENT_TRANSPORT_RETRY_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        this.stripFailedAssistantTurn();
        this.post({
          type: "notice",
          level: "info",
          text: `Network issue — retrying your message (${attempt}/${AGENT_TRANSPORT_RETRY_ATTEMPTS})…`,
        });
        await delayMs(AGENT_TRANSPORT_RETRY_DELAY_MS * attempt);
        if (!(await this.ensureReady(this.client?.connectionClosed ?? true))) {
          return;
        }
      }

      const client = this.client;
      if (!client || !this.sessionId) {
        return;
      }

      try {
        const response = await client.prompt(this.sessionId, blocks, token);
        this.closeStreams();
        const inline = this.lastAssistantInlineTransportError();
        if (inline) {
          if (attempt < AGENT_TRANSPORT_RETRY_ATTEMPTS) {
            this.log.warn(`inline transport error; retrying prompt: ${inline}`);
            continue;
          }
          this.addNotice("error", `Request failed: ${inline}${retriableAgentTransportHint(this.backend)}`);
          return;
        }
        if (response.stopReason === "cancelled") {
          if (this.sendGeneration === generation) {
            this.addNotice("info", "Response stopped.");
          }
        } else if (response.stopReason === "refusal") {
          this.addNotice("warn", "The agent refused to continue this turn.");
        } else if (response.stopReason === "max_tokens") {
          this.addNotice("warn", "The agent hit its token limit for this turn.");
        }
        this.applyPromptUsage(response.usage ?? promptUsageFromMeta(response._meta, this.contextWindowTokens));
        void this.refreshSessions();
        return;
      } catch (error) {
        this.closeStreams();
        if (error instanceof RequestCancelledError) {
          if (this.sendGeneration === generation) {
            this.addNotice("info", "Response stopped.");
          }
          return;
        }
        const message = errorMessage(error);
        const retriable = this.isTransportFailure(message, this.client?.diagnostics ?? "");
        if (retriable && attempt < AGENT_TRANSPORT_RETRY_ATTEMPTS) {
          this.log.warn(`prompt transport error (attempt ${attempt}): ${message}`);
          if (this.client?.connectionClosed) {
            await this.ensureReady(true);
          }
          continue;
        }
        const hint = retriable ? retriableAgentTransportHint(this.backend) : "";
        this.addNotice("error", `Request failed: ${message}${hint}`);
        return;
      }
    }
  }

  private lastAssistantInlineTransportError(): string | undefined {
    for (let index = this.items.length - 1; index >= 0; index -= 1) {
      const item = this.items[index];
      if (item?.kind === "assistant") {
        return inlineRetriableTransportError(item.text);
      }
    }
    return undefined;
  }

  private stripFailedAssistantTurn(): void {
    for (let index = this.items.length - 1; index >= 0; index -= 1) {
      const item = this.items[index];
      if (item?.kind === "assistant") {
        this.removeItem(item.id);
        if (this.activeAssistantId === item.id) {
          this.activeAssistantId = undefined;
        }
        return;
      }
    }
  }

  private removeItem(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) {
      return;
    }
    this.items.splice(index, 1);
    this.itemById.delete(id);
    this.streamRawText.delete(id);
    this.post({ type: "item.remove", id });
  }

  async cancel(): Promise<void> {
    const client = this.client;
    const sessionId = this.sessionId;
    if (!client || !sessionId || !this.busy) {
      return;
    }
    this.cancelling = true;
    this.supersedeBlockingRequests();
    await client.cancel(sessionId);
    // If the agent does not acknowledge quickly, drop the local request.
    setTimeout(() => {
      if (this.cancellation) {
        this.cancellation.cancel();
      }
    }, 4000).unref?.();
  }

  private buildBlocks(prompt: string, chips: ContextChip[]): ContentBlock[] {
    const blocks: ContentBlock[] = [];
    const sizes = getConfig().maxContextChars;
    for (const chip of chips) {
      if (chip.kind === "image" && chip.text) {
        blocks.push({
          type: "image",
          data: chip.text,
          mimeType: chip.mimeType ?? "image/png",
        });
      } else if (chip.kind === "file" && chip.path) {
        blocks.push({
          type: "resource_link",
          name: path.basename(chip.path),
          uri: vscode.Uri.file(chip.path).toString(),
          title: chip.detail ?? chip.label,
        });
        if (chip.range) {
          blocks.push({ type: "text", text: `Focus file ${chip.detail ?? chip.label}.` });
        }
      } else {
        const section = chipToPromptSection(chip);
        blocks.push({ type: "text", text: section.length > sizes ? section.slice(0, sizes) : section });
      }
    }
    blocks.push({ type: "text", text: prompt });
    return blocks;
  }

  /* ---------------------------- transcript ------------------------------ */

  private resetTranscript(options?: { notifyWebview?: boolean }): void {
    this.clearPendingDeltas();
    this.items = [];
    this.itemById.clear();
    this.toolByCallId.clear();
    this.streamRawText.clear();
    this.activeAssistantId = undefined;
    this.activeThinkingId = undefined;
    this.activeUserId = undefined;
    this.pendingUserRaw = undefined;
    this.planTranscriptItemId = undefined;
    this.planChatTodosCache = [];
    this.activePlanUri = undefined;
    this.linkedPlanPaths.clear();
    if (options?.notifyWebview !== false) {
      this.post({ type: "cleared" });
    }
  }

  private appendItem(item: ChatItem): void {
    this.items.push(item);
    this.itemById.set(item.id, item);
    if (item.kind === "tool") {
      this.toolByCallId.set(item.toolCallId, item.id);
    }
    this.post({ type: "item.add", item });
  }

  private insertItemAt(index: number, item: ChatItem): void {
    const at = Math.min(Math.max(0, index), this.items.length);
    this.items.splice(at, 0, item);
    this.itemById.set(item.id, item);
    if (item.kind === "tool") {
      this.toolByCallId.set(item.toolCallId, item.id);
    }
    const next = this.items[at + 1];
    this.post({
      type: "item.add",
      item,
      ...(next ? { insertBeforeId: next.id } : {}),
    });
  }

  private patchItem(id: string, patch: Partial<ChatItem>): void {
    const item = this.itemById.get(id);
    if (!item) {
      return;
    }
    Object.assign(item, patch);
    this.post({ type: "item.patch", id, patch });
  }

  private appendSanitizedDelta(
    id: string,
    chunk: string,
    allowed: "assistant" | "thinking" | "user",
  ): void {
    const item = this.itemById.get(id);
    if (!item || item.kind !== allowed) {
      return;
    }
    const raw = (this.streamRawText.get(id) ?? "") + chunk;
    this.streamRawText.set(id, raw);
    const clean = stripCursorHarnessMarkup(raw);
    const prevClean = item.text;
    item.text = clean;
    if (clean === prevClean) {
      return;
    }
    if (clean.startsWith(prevClean)) {
      this.queueDelta(id, clean.slice(prevClean.length));
    } else {
      this.pendingDeltas.delete(id);
      this.patchItem(id, { text: clean } as Partial<ChatItem>);
    }
  }

  private finishStreamRaw(id: string | undefined): void {
    if (id) {
      this.streamRawText.delete(id);
    }
  }

  private addNotice(level: NoticeItem["level"], text: string): void {
    this.appendItem({ kind: "notice", id: nextItemId("notice"), level, text, at: Date.now() });
  }

  private closeStreams(): void {
    let changed = false;
    if (this.activeAssistantId) {
      this.patchItem(this.activeAssistantId, { streaming: false } as Partial<ChatItem>);
      this.finishStreamRaw(this.activeAssistantId);
      this.activeAssistantId = undefined;
      changed = true;
    }
    if (this.activeThinkingId) {
      this.patchItem(this.activeThinkingId, {
        streaming: false,
        endedAt: Date.now(),
      } as Partial<ChatItem>);
      this.finishStreamRaw(this.activeThinkingId);
      this.activeThinkingId = undefined;
      changed = true;
    }
    if (changed) {
      this.captureActiveSessionSnapshot();
    }
  }

  private handleBackgroundSessionUpdate(envelope: SessionUpdateEnvelope): void {
    const sessionId = envelope.sessionId;
    if (!sessionId) {
      return;
    }
    this.ensureOpenTab(sessionId);
    const update = envelope.update as Record<string, unknown>;
    const kind = String(update.sessionUpdate ?? "");
    if (
      kind === "agent_message_chunk" ||
      kind === "agent_thought_chunk" ||
      kind === "tool_call" ||
      kind === "user_message_chunk"
    ) {
      this.setSessionBusyInMap(sessionId, true);
      this.postOpenTabs();
    }
    if (kind === "session_info_update") {
      const title = update.title;
      if (typeof title === "string" && title.trim().length > 0) {
        const meta = this.tabMeta.get(sessionId);
        this.tabMeta.set(sessionId, {
          title,
          openedAt: meta?.openedAt ?? Date.now(),
          ...(meta?.updatedAt ? { updatedAt: meta.updatedAt } : {}),
          ...(meta?.model ? { model: meta.model, mode: meta.mode } : {}),
          ...(meta?.usage ? { usage: meta.usage } : {}),
          workspace: meta?.workspace ?? workspaceCwd(),
        });
        this.postOpenTabs();
      }
    }
    if (kind === "usage_update") {
      const nested = (update.usage ?? update.context ?? update.tokenUsage) as Record<string, unknown> | undefined;
      const usedRaw =
        update.used ??
        update.contextUsed ??
        nested?.used ??
        nested?.contextUsed;
      const sizeRaw = update.size ?? update.contextSize ?? nested?.size ?? nested?.contextSize;
      const used = typeof usedRaw === "number" ? usedRaw : Number(usedRaw);
      const size = typeof sizeRaw === "number" ? sizeRaw : Number(sizeRaw);
      if (Number.isFinite(used) && Number.isFinite(size) && size > 0) {
        const meta = this.tabMeta.get(sessionId);
        const usage: SessionUsage = { used: Math.max(0, used), size: Math.max(1, size), kind: "context" };
        this.tabMeta.set(sessionId, {
          title: meta?.title ?? `Session ${sessionId.slice(0, 8)}`,
          openedAt: meta?.openedAt ?? Date.now(),
          ...(meta?.updatedAt ? { updatedAt: meta.updatedAt } : {}),
          ...(meta?.model ? { model: meta.model, mode: meta.mode } : {}),
          usage,
          workspace: meta?.workspace ?? workspaceCwd(),
        });
        this.postOpenTabs();
      }
    }
  }

  private handleUpdate(envelope: SessionUpdateEnvelope): void {
    if (this.sessionId && envelope.sessionId !== this.sessionId) {
      this.handleBackgroundSessionUpdate(envelope);
      return;
    }
    if (this.busy) {
      this.bumpTurnActivity();
    }
    const update = envelope.update as Record<string, unknown>;
    const kind = String(update.sessionUpdate ?? "");

    switch (kind) {
      case "user_message_chunk": {
        const text = contentText(update.content);
        if (!text) {
          return;
        }
        if (this.activeUserId) {
          this.appendSanitizedDelta(this.activeUserId, text, "user");
          break;
        }
        const raw = (this.pendingUserRaw ?? "") + text;
        const clean = stripCursorHarnessMarkup(raw);
        if (!clean.trim()) {
          this.pendingUserRaw = raw;
          return;
        }
        this.pendingUserRaw = undefined;
        const placement = placementForIncomingUserChunk(this.items, clean);
        if (placement.type === "merge") {
          const existing = this.items[placement.index];
          if (existing?.kind === "user") {
            this.activeUserId = existing.id;
            if (!this.streamRawText.has(existing.id)) {
              this.streamRawText.set(existing.id, existing.text);
            }
            this.appendSanitizedDelta(existing.id, text, "user");
            break;
          }
        }
        const item: UserItem = { kind: "user", id: nextItemId("user"), text: clean, contexts: [], at: Date.now() };
        this.streamRawText.set(item.id, raw);
        this.activeUserId = item.id;
        if (placement.type === "insert") {
          this.insertItemAt(placement.index, item);
        } else {
          this.appendItem(item);
        }
        break;
      }
      case "agent_message_chunk": {
        this.finishStreamRaw(this.activeUserId);
        this.activeUserId = undefined;
        this.pendingUserRaw = undefined;
        const text = contentText(update.content);
        if (!text) {
          return;
        }
        this.closeThinking();
        if (!this.activeAssistantId) {
          const item: AssistantItem = {
            kind: "assistant",
            id: nextItemId("assistant"),
            text: "",
            streaming: true,
            at: Date.now(),
          };
          this.appendItem(item);
          this.activeAssistantId = item.id;
        }
        this.appendSanitizedDelta(this.activeAssistantId, text, "assistant");
        break;
      }
      case "agent_thought_chunk": {
        const text = contentText(update.content);
        if (!text) {
          return;
        }
        if (!this.activeThinkingId) {
          const item: ThinkingItem = {
            kind: "thinking",
            id: nextItemId("thinking"),
            text: "",
            streaming: true,
            at: Date.now(),
          };
          this.appendItem(item);
          this.activeThinkingId = item.id;
        }
        this.appendSanitizedDelta(this.activeThinkingId, text, "thinking");
        break;
      }
      case "tool_call": {
        this.closeStreams();
        this.upsertTool(update as unknown as ToolCall);
        break;
      }
      case "tool_call_update": {
        this.upsertTool(update as unknown as ToolCallUpdate & { toolCallId: string }, true);
        break;
      }
      case "plan": {
        this.applyPlan(update.entries as PlanEntry[] | undefined);
        break;
      }
      case "plan_update": {
        this.applyPlan((update.plan as { entries?: PlanEntry[] } | undefined)?.entries ?? (update.entries as PlanEntry[] | undefined));
        break;
      }
      case "current_mode_update": {
        if (typeof update.currentModeId === "string") {
          this.mode = update.currentModeId;
          this.patchSession();
        }
        break;
      }
      case "config_option_update": {
        this.applyConfigOptions(update.configOptions as SessionConfigOption[] | undefined);
        this.patchSession();
        break;
      }
      case "session_info_update": {
        const title = update.title;
        if (typeof title === "string" && title.trim().length > 0) {
          this.title = title;
          this.syncCurrentTabMeta();
          this.postOpenTabs();
          this.patchSession();
          this.captureActiveSessionSnapshot();
        }
        break;
      }
      case "available_commands_update": {
        const commands = parseAvailableCommands(update.availableCommands);
        if (commands.length > 0) {
          this.availableCommands = commands;
          this.patchSession();
        }
        break;
      }
      case "notice": {
        const text = typeof update.message === "string" ? update.message : typeof update.text === "string" ? update.text : "";
        if (text) {
          const severity = update.severity === "error" ? "error" : update.severity === "warning" ? "warn" : "info";
          this.addNotice(severity, text);
        }
        break;
      }
      case "usage_update": {
        this.applyUsageUpdate(update);
        break;
      }
      case "compaction_update": {
        this.compactionSummaryPending = true;
        this.addNotice("info", "Context was compacted to fit the model window.");
        break;
      }
      case "compaction_summary_chunk": {
        const summary = contentText(update.content);
        if (summary && this.compactionSummaryPending) {
          const clean = stripCursorHarnessMarkup(summary).trim();
          if (clean) {
            const preview = clean.length > 500 ? `${clean.slice(0, 497)}…` : clean;
            this.addNotice("info", `Compaction summary: ${preview}`);
          }
          this.compactionSummaryPending = false;
        }
        break;
      }
      case "subagent_update":
      case "session_message":
      case "session_message_chunk":
        break;
      case "plan_removed": {
        for (const item of [...this.items]) {
          if (item.kind === "plan" || item.kind === "plan_link") {
            this.removeItem(item.id);
          }
        }
        break;
      }
      default:
        this.log.debug(`unknown session update: ${kind}`);
        break;
    }
  }

  private applyUsageUpdate(update: Record<string, unknown>): void {
    const nested = (update.usage ?? update.context ?? update.tokenUsage) as Record<string, unknown> | undefined;
    const usedRaw =
      update.used ??
      update.contextUsed ??
      update.usedTokens ??
      nested?.used ??
      nested?.contextUsed ??
      nested?.inputTokens;
    const sizeRaw =
      update.size ??
      update.contextSize ??
      update.maxTokens ??
      nested?.size ??
      nested?.contextSize ??
      nested?.maxTokens;
    let used = typeof usedRaw === "number" ? usedRaw : Number(usedRaw);
    let size = typeof sizeRaw === "number" ? sizeRaw : Number(sizeRaw);
    if (nested && !Number.isFinite(used) && nested.outputTokens !== undefined) {
      const input = Number(nested.inputTokens ?? 0);
      const output = Number(nested.outputTokens ?? 0);
      if (Number.isFinite(input) || Number.isFinite(output)) {
        used = input + output;
      }
    }
    if (!Number.isFinite(used) || !Number.isFinite(size) || size <= 0) {
      return;
    }
    const costRecord = update.cost as { amount?: unknown; currency?: unknown } | null | undefined;
    const usage: SessionUsage = {
      used: Math.max(0, used),
      size: Math.max(1, size),
      kind: "context",
      ...(costRecord &&
      typeof costRecord.amount === "number" &&
      typeof costRecord.currency === "string"
        ? { cost: { amount: costRecord.amount, currency: costRecord.currency } }
        : {}),
    };
    this.usage = usage;
    this.patchSession();
  }

  private applyPromptUsage(
    usage: { used?: number; size?: number; inputTokens?: number; outputTokens?: number } | undefined,
  ): void {
    if (!usage) {
      return;
    }
    const used =
      usage.used ??
      (usage.inputTokens !== undefined && usage.outputTokens !== undefined
        ? usage.inputTokens + usage.outputTokens
        : undefined);
    if (used === undefined || usage.size === undefined) {
      return;
    }
    this.applyUsageUpdate({ used, size: usage.size });
  }

  private closeThinking(): void {
    if (this.activeThinkingId) {
      this.patchItem(this.activeThinkingId, {
        streaming: false,
        endedAt: Date.now(),
      } as Partial<ChatItem>);
      this.finishStreamRaw(this.activeThinkingId);
      this.activeThinkingId = undefined;
    }
  }

  private upsertTool(call: ToolCall | (ToolCallUpdate & { toolCallId: string }), isUpdate = false): void {
    if (String(call.kind ?? "") === "switch_mode") {
      return;
    }
    const toolCallId = String(call.toolCallId ?? "");
    if (!toolCallId) {
      return;
    }
    const existingId = this.toolByCallId.get(toolCallId);
    if (existingId) {
      const existing = this.itemById.get(existingId);
      if (existing && existing.kind === "tool") {
        const next = applyToolPatch(existing, {
          title: call.title,
          name: call.name,
          kind: call.kind,
          status: call.status,
          rawInput: call.rawInput,
          rawOutput: call.rawOutput,
          content: call.content as unknown[] | undefined,
          locations: call.locations,
        });
        this.patchItem(existingId, {
          title: next.title,
          name: next.name,
          toolKind: next.toolKind,
          status: next.status,
          input: next.input,
          output: next.output,
          diffs: next.diffs,
          locations: next.locations,
          ...(next.terminalId ? { terminalId: next.terminalId } : {}),
          ...(next.completedAt !== undefined ? { completedAt: next.completedAt } : {}),
        });
        if (next.status === "completed") {
          this.tryApplyTodosFromTool(call);
          this.notifyPlanPathsFromTool(call);
        }
      }
      return;
    }
    if (isUpdate) {
      // An update for a tool call we never saw: render what we have.
    }
    const base = applyToolPatch(
      {
        kind: "tool",
        id: nextItemId("tool"),
        toolCallId,
        title: String(call.title ?? "Tool"),
        toolKind: String(call.kind ?? "other"),
        status: "pending",
        diffs: [] as ToolDiff[],
        locations: [],
        at: Date.now(),
      },
      {
        title: call.title,
        name: call.name,
        kind: call.kind,
        status: call.status,
        rawInput: call.rawInput,
        rawOutput: call.rawOutput,
        content: call.content as unknown[] | undefined,
        locations: call.locations,
      },
    );
    this.appendItem(base);
    this.toolByCallId.set(toolCallId, base.id);
    if (base.status === "completed") {
      this.tryApplyTodosFromTool(call);
      this.notifyPlanPathsFromTool(call);
    }
  }

  private notifyPlanPathsFromTool(call: ToolCall | (ToolCallUpdate & { toolCallId: string })): void {
    const status = call.status ?? this.storedToolForCall(call)?.status;
    if (status !== "completed") {
      return;
    }
    const written = this.planPathsWrittenByTool(call);
    for (const planPath of written) {
      const created = !this.linkedPlanPaths.has(planPath);
      this.linkedPlanPaths.add(planPath);
      void this.onPlanFileLinked(planPath, created);
    }
    if (written.length === 0 && this.sessionId && this.toolIsCreatePlan(call)) {
      void this.linkCreatePlanWithoutOutput(call, this.sessionId);
    }
  }

  private rebindPlanTodoState(sessionId: string): void {
    this.planTranscriptItemId = undefined;
    for (const item of this.items) {
      if (item.kind === "plan") {
        this.planTranscriptItemId = item.id;
        this.planChatTodosCache = item.entries.map((entry, index) => ({
          id: `todo-${index + 1}`,
          content: entry.content,
          status: normalizeTodoStatus(entry.status),
        }));
        break;
      }
    }
    const uri = lookupPlanUriForSession(this.context, sessionId);
    if (!uri) {
      return;
    }
    this.rememberActivePlan(uri);
    this.planTodoSeed = this.seedPlanTodosFromUri(uri);
  }

  /** Apply Update TODOs calls saved in a restored transcript to the linked plan file. */
  // AI-assisted: replay saved Update TODOs so the plan file matches completed tool calls
  private async replayStoredTodoUpdates(sessionId: string): Promise<void> {
    await this.planTodoSeed;
    await this.recoverPlanUriForRestoredItems(sessionId);
    if (this.sessionId !== sessionId) {
      return;
    }
    for (const item of this.items) {
      if (item.kind !== "tool" || item.status !== "completed") {
        continue;
      }
      const parsed = parseTodosFromToolInput(item.input);
      if (!parsed) {
        continue;
      }
      await this.syncPlanTodoSnapshots(parsed.todos, parsed.merge, sessionId);
      if (this.sessionId !== sessionId) {
        return;
      }
    }
  }

  private async seedPlanTodosFromUri(uri: vscode.Uri): Promise<void> {
    try {
      const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
      const doc = parsePlanFile(text, path.basename(uri.fsPath).replace(/\.plan\.md$/u, ""));
      this.planChatTodosCache = doc.todos;
      this.upsertPlanChatItem(doc.todos);
    } catch {
      // unreadable plan file
    }
  }

  private rememberActivePlan(uri: vscode.Uri): void {
    this.activePlanUri = uri.toString();
    this.attachPlanUriToPlanItems(this.activePlanUri);
  }

  private resolvePlanUriForTodoSync(sessionId?: string | null): vscode.Uri | undefined {
    if (this.activePlanUri) {
      return vscode.Uri.parse(this.activePlanUri);
    }
    const sid = sessionId ?? this.sessionId;
    if (sid) {
      const bound = lookupPlanUriForSession(this.context, sid);
      if (bound) {
        return bound;
      }
    }
    for (const chip of this.contexts) {
      if (chip.path && isPlanMarkdownPath(chip.path)) {
        return vscode.Uri.file(this.resolveToolFilePath(chip.path));
      }
    }
    for (let index = this.items.length - 1; index >= 0; index -= 1) {
      const item = this.items[index];
      if (item?.kind === "plan_link" && item.planUri) {
        return vscode.Uri.parse(item.planUri);
      }
      if (item?.kind === "plan" && item.planUri) {
        return vscode.Uri.parse(item.planUri);
      }
    }
    return undefined;
  }

  private handleCursorUpdateTodos(params: unknown): void {
    const parsed = parseCursorUpdateTodosNotification(params);
    if (!parsed) {
      return;
    }
    const record = params as Record<string, unknown>;
    const sessionId = typeof record.sessionId === "string" ? record.sessionId : this.sessionId;
    void this.syncPlanTodoSnapshots(parsed.todos, parsed.merge, sessionId);
  }

  // AI-assisted: use the input saved on the tool card when the completion update omits it
  private tryApplyTodosFromTool(call: ToolCall | (ToolCallUpdate & { toolCallId: string })): void {
    const parsed =
      parseTodosFromToolInput(call.rawInput) ?? parseTodosFromToolInput(this.storedToolForCall(call)?.input);
    if (!parsed) {
      return;
    }
    void this.syncPlanTodoSnapshots(parsed.todos, parsed.merge, this.sessionId);
  }

  private syncPlanTodoSnapshots(
    snapshots: AcpTodoSnapshot[],
    merge: boolean,
    sessionId?: string | null,
    options?: { showInChat?: boolean },
  ): Promise<void> {
    const run = this.planTodoSyncQueue
      .then(() => this.applyPlanTodoSnapshots(snapshots, merge, sessionId, options))
      .catch((error) => {
        this.log.warn(`plan todo sync failed: ${errorMessage(error)}`);
      });
    this.planTodoSyncQueue = run;
    return run;
  }

  // AI-assisted: write TODO updates to the plan file in the order they arrived
  private async applyPlanTodoSnapshots(
    snapshots: AcpTodoSnapshot[],
    merge: boolean,
    sessionId?: string | null,
    options?: { showInChat?: boolean },
  ): Promise<void> {
    if (snapshots.length === 0) {
      return;
    }
    const showInChat = options?.showInChat ?? this.shouldShowPlanTodosInChat();
    const uri = this.resolvePlanUriForTodoSync(sessionId);
    if (uri) {
      const doc = await applyTodoSnapshotsToPlanFile(uri, snapshots, merge);
      if (doc) {
        this.planChatTodosCache = doc.todos;
        if (showInChat) {
          this.upsertPlanChatItem(doc.todos);
        }
        void this.refreshPlanCatalog();
        this.log.debug(`plan todo sync: wrote ${snapshots.length} update(s) to ${uri.fsPath}`);
        return;
      }
    }
    const merged = mergeTodoSnapshotsIntoDocument(
      { name: "Plan", overview: "", todos: this.planChatTodosCache, body: "" },
      snapshots,
      merge,
    );
    this.planChatTodosCache = merged.todos;
    if (showInChat) {
      this.upsertPlanChatItem(merged.todos);
    }
    this.log.debug(`plan todo sync: updated chat only (${snapshots.length} todos, merge=${merge})`);
  }

  private planUriForChatPlanItem(): string | undefined {
    const uri = this.resolvePlanUriForTodoSync(this.sessionId);
    return uri?.toString();
  }

  private attachPlanUriToPlanItems(planUri: string): void {
    let attached = false;
    for (const item of this.items) {
      if (item.kind === "plan") {
        attached = true;
        if (item.planUri !== planUri) {
          this.patchItem(item.id, { planUri } as Partial<ChatItem>);
        }
      }
    }
    if (attached) {
      this.removePlanLinksCoveredByCard(planUri);
    }
  }

  private enrichPlanItemsWithBoundUri(sessionId: string): void {
    const bound = lookupPlanUriForSession(this.context, sessionId);
    if (!bound) {
      return;
    }
    this.attachPlanUriToPlanItems(bound.toString());
  }

  private upsertPlanChatItem(todos: PlanTodo[]): void {
    const entries = todos.map((todo) => ({
      content: todo.content,
      priority: todo.priority ?? "medium",
      status: todo.status,
    }));
    const planPatch = (() => {
      const planUri = this.planUriForChatPlanItem();
      return planUri ? { planUri } : {};
    })();
    if (this.planTranscriptItemId) {
      const existing = this.itemById.get(this.planTranscriptItemId);
      if (existing?.kind === "plan") {
        this.patchItem(this.planTranscriptItemId, { entries, ...planPatch } as Partial<ChatItem>);
        if (planPatch.planUri) {
          this.removePlanLinksCoveredByCard(planPatch.planUri);
        }
        return;
      }
    }
    for (const item of this.items) {
      if (item.kind === "plan") {
        this.planTranscriptItemId = item.id;
        this.patchItem(item.id, { entries, ...planPatch } as Partial<ChatItem>);
        if (planPatch.planUri) {
          this.removePlanLinksCoveredByCard(planPatch.planUri);
        }
        return;
      }
    }
    const planItem: PlanItem = {
      kind: "plan",
      id: nextItemId("plan"),
      entries,
      at: Date.now(),
      ...planPatch,
    };
    this.appendItem(planItem);
    this.planTranscriptItemId = planItem.id;
    if (planItem.planUri) {
      this.removePlanLinksCoveredByCard(planItem.planUri);
    }
  }

  /** Drop a separate plan link card once the plan todo card can open the same file. */
  // AI-assisted: avoid a duplicate plan link beside the plan card
  private removePlanLinksCoveredByCard(planUri: string): void {
    for (const item of [...this.items]) {
      if (item.kind === "plan_link" && item.planUri === planUri) {
        this.removeItem(item.id);
      }
    }
  }

  private applyPlan(entries: PlanEntry[] | undefined): void {
    if (!entries || entries.length === 0) {
      return;
    }
    const snapshots = snapshotsFromPlanEntries(entries);
    void this.syncPlanTodoSnapshots(snapshots, false, this.sessionId, { showInChat: true });
  }

  /* ---------------------------- permissions ----------------------------- */

  private loadPermissionGrants(): void {
    const stored = this.context.globalState.get<PermissionGrantsStore>(PERMISSION_GRANTS_STORAGE_KEY) ?? {};
    this.permissionGrants.clear();
    for (const [key, decision] of Object.entries(stored)) {
      if (decision === "allow" || decision === "reject") {
        this.permissionGrants.set(key, decision);
      }
    }
  }

  private async persistPermissionGrants(): Promise<void> {
    const store: PermissionGrantsStore = Object.fromEntries(this.permissionGrants);
    await this.context.globalState.update(PERMISSION_GRANTS_STORAGE_KEY, store);
  }

  private rememberPermissionGrant(request: RequestPermissionRequest, decision: PermissionGrantDecision): void {
    rememberPermissionGrantDecision(this.permissionGrants, request, decision);
    void this.persistPermissionGrants();
  }

  resetSavedPermissionGrants(): void {
    this.permissionGrants.clear();
    void this.persistPermissionGrants();
  }

  async clearPermissionGrants(): Promise<void> {
    if (this.permissionGrants.size === 0) {
      void vscode.window.showInformationMessage("No saved permission choices to clear.");
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      "Clear all “Always allow / reject” choices saved by Grok Build?",
      { modal: true },
      "Clear",
    );
    if (choice !== "Clear") {
      return;
    }
    this.resetSavedPermissionGrants();
    void vscode.window.showInformationMessage("Saved permission choices cleared.");
  }

  private storedPermissionResponse(request: RequestPermissionRequest): RequestPermissionResponse | undefined {
    const stored = lookupPermissionGrant(this.permissionGrants, request);
    if (stored === "allow") {
      const option = pickAllowOption(request.options);
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : undefined;
    }
    if (stored === "reject") {
      const option = pickRejectOption(request.options);
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : undefined;
    }
    return undefined;
  }

  private finishPermissionChoice(
    request: RequestPermissionRequest,
    optionId: string,
    displayOptions: { optionId: string; name: string; kind: string }[],
  ): RequestPermissionResponse {
    const display = displayOptions.find((option) => option.optionId === optionId);
    const agentOption = request.options.find((option) => option.optionId === optionId);
    const grant = grantDecisionForChoice(optionId, display?.kind ?? agentOption?.kind);
    if (grant) {
      this.rememberPermissionGrant(request, grant);
    }
    const agentOptionId = agentOptionIdForGrant(request.options, optionId, display?.kind ?? agentOption?.kind);
    if (!agentOptionId) {
      return { outcome: { outcome: "cancelled" } };
    }
    return { outcome: { outcome: "selected", optionId: agentOptionId } };
  }

  private async askPermission(rawRequest: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const request: RequestPermissionRequest = {
      ...rawRequest,
      options: normalizePermissionOptions(rawRequest.options),
      toolCall: {
        ...rawRequest.toolCall,
        kind: inferToolKind({
          kind: rawRequest.toolCall.kind,
          title: rawRequest.toolCall.title,
          name: rawRequest.toolCall.name,
          rawInput: rawRequest.toolCall.rawInput,
        }) as RequestPermissionRequest["toolCall"]["kind"],
      },
    };
    if (this.cancelling) {
      // ACP requires clients to answer pending permission requests with `cancelled`
      // once `session/cancel` has been sent.
      return { outcome: { outcome: "cancelled" } };
    }
    const kind = String(request.toolCall.kind ?? "other");
    const autoApprove = getConfig().autoApprove;
    const auto = autoApprove === "always" || (autoApprove === "readOnly" && READ_ONLY_KINDS.has(kind));
    if (auto) {
      const option =
        request.options.find((option) => option.kind === "allow_always") ??
        request.options.find((option) => option.kind === "allow_once") ??
        request.options[0];
      if (option) {
        return { outcome: { outcome: "selected", optionId: option.optionId } };
      }
    }

    const stored = this.storedPermissionResponse(request);
    if (stored) {
      return stored;
    }

    const displayOptions = augmentPermissionOptions(request.options).map((option) => ({
      optionId: option.optionId,
      name: option.name,
      kind: option.kind,
    }));

    if (kind === "switch_mode") {
      const parsed = parseSwitchModeInput(request.toolCall.rawInput, request.toolCall.title ?? undefined);
      const targetModeId = parsed?.targetModeId ?? "agent";
      if (getConfig().autoApproveModeSwitch === "always") {
        const option = pickAllowOption(request.options);
        if (option) {
          return { outcome: { outcome: "selected", optionId: option.optionId } };
        }
      }
      const id = nextItemId("mode");
      const item: ModeSwitchItem = {
        kind: "mode_switch",
        id,
        targetModeId,
        targetModeLabel: modeLabelForId(targetModeId, this.modes),
        ...(parsed?.explanation ? { explanation: parsed.explanation } : {}),
        options: displayOptions,
        expiresAt: Date.now() + MODE_SWITCH_TIMEOUT_MS,
        at: Date.now(),
      };
      this.appendItem(item);
      return this.pendingModeSwitchPermission(id, item, request, displayOptions);
    }

    const id = nextItemId("perm");
    const item: PermissionItem = {
      kind: "permission",
      id,
      title: String(request.toolCall.title ?? "Permission required"),
      toolKind: kind,
      ...(stringifyInput(request.toolCall.rawInput) ? { detail: stringifyInput(request.toolCall.rawInput) } : {}),
      options: displayOptions,
      at: Date.now(),
    };
    this.appendItem(item);

    return this.pendingModeSwitchPermission(id, item, request, displayOptions, PERMISSION_NUDGE_MS);
  }

  private pendingModeSwitchPermission(
    id: string,
    item: PermissionItem | ModeSwitchItem,
    request: RequestPermissionRequest,
    displayOptions: { optionId: string; name: string; kind: string }[],
    nudgeMs = MODE_SWITCH_TIMEOUT_MS,
  ): Promise<RequestPermissionResponse> {
    return new Promise<RequestPermissionResponse>((resolve) => {
      const allowOnce = displayOptions.find((option) => option.kind === "allow_once") ?? pickAllowOption(
        request.options.map((option) => ({ ...option, kind: option.kind })),
      );
      const allowOptionId = allowOnce?.optionId;

      const nudge = setTimeout(() => {
        if (!this.pendingPermissions.has(id)) {
          return;
        }
        if (item.kind === "permission") {
          this.addNotice("info", "Waiting for your approval on the tool request below.");
        }
      }, nudgeMs === MODE_SWITCH_TIMEOUT_MS ? PERMISSION_NUDGE_MS : nudgeMs);
      nudge.unref?.();

      const timeout =
        item.kind === "mode_switch" && allowOptionId
          ? setTimeout(() => {
              const resolver = this.pendingPermissions.get(id);
              if (!resolver) {
                return;
              }
              resolver(allowOptionId);
            }, MODE_SWITCH_TIMEOUT_MS)
          : undefined;
      timeout?.unref?.();

      this.pendingPermissions.set(id, (optionId) => {
        clearTimeout(nudge);
        if (timeout) {
          clearTimeout(timeout);
        }
        if (optionId === null) {
          this.patchItem(id, { resolved: { optionId: "", label: "Cancelled" } } as Partial<ChatItem>);
          resolve({ outcome: { outcome: "cancelled" } });
          return;
        }
        const autoSwitch = item.kind === "mode_switch" && optionId === allowOptionId;
        const label = autoSwitch
          ? "Switched automatically"
          : (displayOptions.find((option) => option.optionId === optionId)?.name ?? optionId);
        this.patchItem(id, {
          resolved: { optionId, label, ...(autoSwitch ? { timedOut: true } : {}) },
        } as Partial<ChatItem>);
        resolve(this.finishPermissionChoice(request, optionId, displayOptions));
      });
    });
  }

  respondPermission(id: string, optionId: string): void {
    const resolver = this.pendingPermissions.get(id);
    if (!resolver) {
      return;
    }
    this.pendingPermissions.delete(id);
    resolver(optionId);
  }

  private resolvePermissions(_optionId: string | null): void {
    for (const [id, resolver] of this.pendingPermissions) {
      this.pendingPermissions.delete(id);
      resolver(null);
    }
  }

  /** Cancel in-flight permission and interaction requests. */
  private supersedeBlockingRequests(): void {
    this.resolvePermissions(null);
    this.resolveInteractions(null);
  }

  /* ----------------------------- contexts ------------------------------- */

  addContext(chip: ContextChip): void {
    this.contexts.push(chip);
    this.post({ type: "contexts", contexts: this.contexts });
  }

  addSelectionFromEditor(editor: vscode.TextEditor | undefined): boolean {
    if (!editor || editor.selection.isEmpty) {
      return false;
    }
    const chip = selectionChip(editor, { maxChars: getConfig().maxContextChars });
    if (!chip) {
      return false;
    }
    this.addContext(chip);
    return true;
  }

  addFile(uri: vscode.Uri | undefined, editor: vscode.TextEditor | undefined): boolean {
    const target = uri ?? editor?.document.uri;
    if (!target || target.scheme !== "file") {
      return false;
    }
    this.addContext(fileChip(target, editor));
    return true;
  }

  async addDiagnostics(uri: vscode.Uri | undefined): Promise<void> {
    const chip = await diagnosticsChip(uri, { maxChars: getConfig().maxContextChars });
    this.addContext(chip);
  }

  async attachViaQuickPick(): Promise<void> {
    await this.attachKind("selection");
  }

  async attachKind(kind: "selection" | "file" | "diagnostics" | "image"): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (kind === "selection") {
      if (!this.addSelectionFromEditor(editor)) {
        this.addNotice("info", "Select some code in the editor first.");
      }
      return;
    }
    if (kind === "file") {
      if (!this.addFile(undefined, editor)) {
        this.addNotice("info", "Open a workspace file to attach.");
      }
      return;
    }
    if (kind === "diagnostics") {
      await this.addDiagnostics(editor?.document.uri);
      return;
    }
    await this.attachImage();
  }

  private async attachImage(): Promise<void> {
    if (!this.promptImages) {
      this.addNotice("warn", "This agent session does not accept image attachments.");
      return;
    }
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: "Attach image",
      filters: { Images: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] },
    });
    const uri = picked?.[0];
    if (!uri) {
      return;
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.byteLength > 8 * 1024 * 1024) {
      this.addNotice("warn", "Images must be 8 MB or smaller.");
      return;
    }
    const ext = path.extname(uri.fsPath).replace(".", "").toLowerCase();
    const mimeType =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "gif"
          ? "image/gif"
          : ext === "webp"
            ? "image/webp"
            : ext === "bmp"
              ? "image/bmp"
              : "image/png";
    this.addImageChip(path.basename(uri.fsPath), mimeType, Buffer.from(bytes).toString("base64"), `${(bytes.byteLength / 1024).toFixed(1)} KB`);
  }

  addImageChip(label: string, mimeType: string, base64: string, detail?: string): void {
    if (!this.promptImages) {
      this.addNotice("warn", "This agent session does not accept image attachments.");
      return;
    }
    if (base64.length > 12_000_000) {
      this.addNotice("warn", "Images must be 8 MB or smaller.");
      return;
    }
    this.addContext({
      id: nextItemId("ctx"),
      kind: "image",
      label,
      detail,
      mimeType,
      text: base64,
    });
  }

  private fileSearchEntry(uri: vscode.Uri, isDirectory: boolean): FileSearchEntry {
    const mapper = this.webviewUriMapper;
    const icon = mapper ? resolveFileIconView(uri, isDirectory, mapper) : undefined;
    return {
      path: uri.fsPath,
      label: path.basename(uri.fsPath),
      description: vscode.workspace.asRelativePath(uri, false),
      ...(isDirectory ? { isDirectory: true } : {}),
      ...(icon ? { icon } : {}),
    };
  }

  private workspaceRootUri(): vscode.Uri | undefined {
    const cwd = workspaceCwd();
    return cwd ? vscode.Uri.file(cwd) : vscode.workspace.workspaceFolders?.[0]?.uri;
  }

  private async listWorkspaceDirectory(relativeDirectory: string): Promise<FileSearchEntry[]> {
    const root = this.workspaceRootUri();
    if (!root) {
      return [];
    }
    const relative = normalizeBrowseDirectory(root.fsPath, relativeDirectory);
    const target = relative.length > 0 ? vscode.Uri.joinPath(root, ...relative.split("/")) : root;
    try {
      const listing = await vscode.workspace.fs.readDirectory(target);
      const entries = listing
        .filter(([name]) => shouldListWorkspaceName(name))
        .map(([name, fileType]) => {
          const uri = vscode.Uri.joinPath(target, name);
          const isDirectory = fileType === vscode.FileType.Directory;
          const entry = this.fileSearchEntry(uri, isDirectory);
          entry.description = pathRelativeToWorkspaceRoot(root.fsPath, uri.fsPath);
          return entry;
        });
      return sortDirectoryListingEntries(entries);
    } catch (error) {
      this.log.warn(`list ${relative || "."} failed: ${errorMessage(error)}`);
      return [];
    }
  }

  async browseWorkspaceFiles(directory: string, requestId: number): Promise<void> {
    const root = this.workspaceRootUri();
    if (!root) {
      this.post({
        type: "fileBrowseResults",
        requestId,
        directory: "",
        parentDirectory: null,
        files: [],
      });
      return;
    }
    const relative = normalizeBrowseDirectory(root.fsPath, directory);
    const entries = await this.listWorkspaceDirectory(relative);
    const parentDirectory =
      relative.length === 0
        ? null
        : relative.includes("/")
          ? relative.slice(0, relative.lastIndexOf("/"))
          : "";
    this.post({
      type: "fileBrowseResults",
      requestId,
      directory: relative,
      parentDirectory,
      files: entries,
    });
  }

  /** Open `file:` tabs in editor groups; active editor first. */
  private openWorkspaceFileTabPaths(): string[] {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const push = (fsPath: string): void => {
      const key = path.normalize(fsPath);
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      ordered.push(fsPath);
    };
    const active = vscode.window.activeTextEditor?.document.uri;
    if (active?.scheme === "file") {
      push(active.fsPath);
    }
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = tabInputUri(tab.input);
        if (uri?.scheme === "file") {
          push(uri.fsPath);
        }
      }
    }
    return ordered;
  }

  async searchWorkspaceFiles(query: string, requestId: number): Promise<void> {
    const root = this.workspaceRootUri();
    const openPaths = this.openWorkspaceFileTabPaths();
    const needle = query.trim();
    const createEntry = (fsPath: string, isDirectory: boolean): FileSearchEntry => {
      const entry = this.fileSearchEntry(vscode.Uri.file(fsPath), isDirectory);
      if (root) {
        entry.description = pathRelativeToWorkspaceRoot(root.fsPath, fsPath);
      }
      return entry;
    };

    let entries: FileSearchEntry[];
    if (needle.length === 0) {
      const listing = await this.listWorkspaceDirectory("");
      const files = listing.filter((entry) => !entry.isDirectory);
      const directories = listing.filter((entry) => entry.isDirectory);
      entries = filterWorkspaceEntries(files, directories, {
        query: "",
        prioritizedOpenPaths: openPaths,
        createEntryForPath: (fsPath) => createEntry(fsPath, false),
        limit: WORKSPACE_FILE_SEARCH_RESULT_LIMIT,
      });
    } else if (root) {
      entries = await buildMentionSearchEntries({
        rootFsPath: root.fsPath,
        query: needle,
        openPaths,
        createEntry,
        limit: WORKSPACE_FILE_SEARCH_RESULT_LIMIT,
      });
    } else {
      entries = [];
    }
    this.post({ type: "fileSearchResults", requestId, files: entries });
  }

  /** `@` mention picked from the in-composer file list. */
  async selectMention(filePath: string): Promise<void> {
    const uri = vscode.Uri.file(filePath);
    const editor = vscode.window.activeTextEditor;
    const chip = fileChip(uri, editor);
    this.post({ type: "inlineMentionAdded", chip });
  }

  removeContext(id: string): void {
    this.contexts = this.contexts.filter((chip) => chip.id !== id);
    this.post({ type: "contexts", contexts: this.contexts });
  }

  /* -------------------------------- UI ---------------------------------- */

  handleWebviewMessage(message: WebviewMessage): void {
    switch (message.type) {
      case "ready":
        break;
      case "send":
        void this.send(message.text, message.mentions ?? [], message.parts);
        break;
      case "cancel":
        void this.cancel();
        break;
      case "newSession":
        void this.newSession();
        break;
      case "loadSession":
        void this.loadSession(message.sessionId, { forceReload: message.forceReload }).catch((error) =>
          this.fail(errorMessage(error)),
        );
        break;
      case "closeSession":
        void this.closeSession(message.sessionId);
        break;
      case "deleteSession":
        void this.deleteSavedSession(message.sessionId);
        break;
      case "listSessions":
        void this.refreshSessions();
        break;
      case "setMode":
        void this.setMode(message.modeId);
        break;
      case "setModel":
        void this.setModel(message.modelId);
        break;
      case "setFast":
        void this.setFast(message.enabled);
        break;
      case "pickFile":
        break;
      case "searchFiles":
        void this.searchWorkspaceFiles(message.query, message.requestId);
        break;
      case "browseFiles":
        void this.browseWorkspaceFiles(message.directory, message.requestId);
        break;
      case "selectMention":
        void this.selectMention(message.path);
        break;
      case "attachKind":
        void this.attachKind(message.kind);
        break;
      case "attachImage": {
        const bytes = Math.floor((message.data.length * 3) / 4);
        this.addImageChip("", message.mimeType, message.data, `${(bytes / 1024).toFixed(1)} KB`);
        break;
      }
      case "permission":
        this.respondPermission(message.id, message.optionId);
        break;
      case "interaction":
        this.respondInteraction(message.id, {
          action: message.action,
          ...(message.answers ? { answers: message.answers } : {}),
          ...(message.feedback ? { feedback: message.feedback } : {}),
          ...(message.content ? { content: message.content } : {}),
        });
        break;
      case "refreshPlanCatalog":
        void this.refreshPlanCatalog();
        break;
      case "newPlan":
        void this.startNewPlan();
        break;
      case "openPlan":
        void this.openPlanEditorOnly(message.path);
        break;
      case "deletePlan":
        void this.deletePlanFile(message.path);
        break;
      case "openPlanSession":
        void this.openPlanSessionByPath(message.path);
        break;
      case "openPlanLink":
        void this.openPlanEditorOnly(vscode.Uri.parse(message.planUri).fsPath);
        break;
      case "searchPlans":
        void this.searchPlans(message.query, message.requestId);
        break;
      case "openDiff":
        void this.openDiff(message.toolId, message.index);
        break;
      case "openFile":
        void this.openFile(message.path, message.line, message.endLine);
        break;
      case "openLink":
        void this.openLink(message.href);
        break;
      case "openTerminalOutput":
        this.revealShellOutput(message.terminalId);
        break;
      case "removeContext":
        this.removeContext(message.id);
        break;
      case "attach":
        break;
      case "retry":
        void this.ensureReady(true);
        break;
      case "webviewError": {
        this.log.error(`webview error: ${message.message}${message.detail ? `\n${message.detail}` : ""}`);
        break;
      }
      case "showLog":
        this.log.show(true);
        break;
      case "loadOlderTranscript":
        this.loadOlderTranscript();
        break;
      case "openSettings":
        void vscode.commands.executeCommand("workbench.action.openSettings", "@ext:znikot.grok-build");
        break;
    }
  }

  private workspaceFolderPaths(): string[] {
    return vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [];
  }

  private resolveToolFilePath(filePath: string): string {
    return resolveAgentFilePath(filePath, {
      workspaceCwd: workspaceCwd(),
      workspaceFolderPaths: this.workspaceFolderPaths(),
    });
  }

  async openDiff(toolId: string, index: number): Promise<void> {
    const item = this.itemById.get(toolId);
    if (!item || item.kind !== "tool") {
      return;
    }
    const diff = item.diffs[index];
    if (!diff) {
      return;
    }
    await this.openDiffForChange(diff);
  }

  private async openDiffForChange(diff: ToolDiff): Promise<void> {
    const resolved = this.resolveToolFilePath(diff.path);
    const baseName = path.basename(resolved);
    try {
      const language = languageForPath(resolved);
      const left = await vscode.workspace.openTextDocument({
        content: diff.oldText ?? "",
        language,
      });
      const right = existsSync(resolved)
        ? await vscode.workspace.openTextDocument(vscode.Uri.file(resolved))
        : await vscode.workspace.openTextDocument({
            content: diff.newText,
            language,
          });
      const title = existsSync(resolved) ? `${baseName} ↔ Agent changes` : `${baseName} (new file)`;
      await vscode.commands.executeCommand(
        "vscode.diff",
        left.uri,
        right.uri,
        title,
        { preview: false },
      );
    } catch (error) {
      this.log.warn(`could not open diff for ${resolved}: ${errorMessage(error)}`);
      void vscode.window.showWarningMessage(`Grok Build: cannot open diff for ${baseName}.`);
    }
  }

  /** Open (or reveal) a file the agent read, edited or that the user attached. */
  private findToolDiffForPath(filePath: string): ToolDiff | undefined {
    const resolved = this.resolveToolFilePath(filePath);
    for (const item of this.items) {
      if (item.kind !== "tool") {
        continue;
      }
      for (const diff of item.diffs) {
        if (diff.path === filePath || this.resolveToolFilePath(diff.path) === resolved) {
          return diff;
        }
      }
    }
    return undefined;
  }

  async openFile(filePath: string, line?: number, endLine?: number): Promise<void> {
    const absolute = this.resolveToolFilePath(filePath);
    if (isPlanMarkdownPath(absolute) && existsSync(absolute)) {
      await openPlanInEditor(vscode.Uri.file(absolute), this.log);
      return;
    }
    try {
      if (existsSync(absolute)) {
        await openWorkspaceFile(vscode.Uri.file(absolute), line, endLine);
        return;
      }
      const pending = this.findToolDiffForPath(filePath);
      if (!pending) {
        throw new Error("missing");
      }
      const document = await vscode.workspace.openTextDocument({
        content: pending.newText,
        language: languageForPath(absolute),
      });
      const editor = await vscode.window.showTextDocument(document, {
        preview: false,
        viewColumn: vscode.ViewColumn.Active,
      });
      if (line && line > 0) {
        const startLine = Math.min(line - 1, Math.max(0, document.lineCount - 1));
        const end = Math.min(Math.max(startLine, (endLine ?? line) - 1), Math.max(0, document.lineCount - 1));
        const start = new vscode.Position(startLine, 0);
        const endPosition = new vscode.Position(end, document.lineAt(end).text.length);
        editor.selection = new vscode.Selection(start, endPosition);
        editor.revealRange(
          new vscode.Range(start, endPosition),
          vscode.TextEditorRevealType.InCenterIfOutsideViewport,
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message === "missing") {
        void vscode.window.showWarningMessage(`Grok Build: file not found (${absolute}).`);
        return;
      }
      this.log.warn(`could not open ${absolute}: ${errorMessage(error)}`);
      void vscode.window.showWarningMessage(`Grok Build: cannot open ${absolute}.`);
    }
  }

  async openLink(href: string): Promise<void> {
    if (!/^https?:\/\//i.test(href)) {
      return;
    }
    try {
      await vscode.env.openExternal(vscode.Uri.parse(href));
    } catch (error) {
      this.log.warn(`could not open link ${href}: ${errorMessage(error)}`);
    }
  }

  get commands(): { name: string; description: string }[] {
    return this.availableCommands;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /** Drop the ACP process so the next request starts a fresh one (settings changed). */
  resetConnection(reason: string): void {
    if (!this.client) {
      return;
    }
    this.log.info(`restarting the agent process: ${reason}`);
    this.resolvePermissions(null);
    this.resolveInteractions(null);
    this.disposeClient();
    this.error = undefined;
    this.postState();
  }

  private revealShellOutput(terminalId: string): void {
    const snapshot = this.client?.revealTerminalOutput(terminalId);
    if (!snapshot) {
      void vscode.window.showInformationMessage("Shell output is no longer available for this command.");
      return;
    }
    this.shellOutputChannel.clear();
    this.shellOutputChannel.appendLine(snapshot.output || "(no output captured)");
    if (snapshot.truncated) {
      this.shellOutputChannel.appendLine("\n… output truncated (see Grok Build log for full capture limits).");
    }
    this.shellOutputChannel.show(true);
  }

  dispose(): void {
    if (this.sessionsListRefreshTimer) {
      clearTimeout(this.sessionsListRefreshTimer);
      this.sessionsListRefreshTimer = undefined;
    }
    for (const [sessionId, timer] of this.persistSnapshotTimers) {
      clearTimeout(timer);
      void this.flushPersistSnapshot(sessionId);
    }
    this.persistSnapshotTimers.clear();
    this.disposed = true;
    this.clearPendingDeltas();
    if (this.planUsageRefresh) {
      clearInterval(this.planUsageRefresh);
      this.planUsageRefresh = undefined;
    }
    this.resolvePermissions(null);
    this.resolveInteractions(null);
    this.cancellation?.dispose();
    this.disposeClient();
    this.shellOutputChannel.dispose();
    this.sinks.clear();
  }

  private async authenticateIfNeeded(client: AcpClient, init: { authMethods?: { id: string }[] }): Promise<void> {
    if (this.backend !== "grok") {
      return;
    }
    const methods = init.authMethods ?? [];
    if (!methods.some((method) => method.id === "cached_token")) {
      return;
    }
    try {
      await client.authenticate("cached_token");
      this.log.info("authenticated Grok Build with cached_token");
    } catch (error) {
      this.log.warn(`Grok cached_token authentication failed: ${errorMessage(error)}`);
    }
  }

  private registerInteractionHandlers(client: AcpClient): void {
    for (const method of ASK_METHODS) {
      client.onClientRequest(method, (params) => this.handleAskQuestion(params));
    }
    for (const method of CREATE_PLAN_METHODS) {
      client.onClientRequest(method, (params) => this.handleCreatePlan(params));
    }
    for (const method of EXIT_PLAN_METHODS) {
      client.onClientRequest(method, (params) => this.handleExitPlan(params));
    }
    for (const method of ELICIT_METHODS) {
      client.onClientRequest(method, (params) => this.handleElicit(params));
    }
  }

  private handleCursorNotice(method: string, params: unknown): void {
    if (method === "cursor/task") {
      const record = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
      const title = typeof record.title === "string" ? record.title : typeof record.description === "string" ? record.description : "Subagent task finished";
      this.addNotice("info", title);
      return;
    }
    if (method === "cursor/generate_image") {
      const record = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
      const pathValue = typeof record.path === "string" ? record.path : typeof record.uri === "string" ? record.uri : "";
      this.addNotice("info", pathValue ? `Generated image: ${pathValue}` : "The agent generated an image.");
    }
  }

  private async handleAskQuestion(params: unknown): Promise<unknown> {
    const parsed = parseAskQuestionRequest(params);
    if (!parsed) {
      return askQuestionResponse("cancelled");
    }
    if (this.cancelling) {
      return askQuestionResponse("cancelled");
    }
    const id = nextItemId("question");
    this.appendItem({
      kind: "question",
      id,
      title: parsed.title,
      questions: parsed.questions,
      at: Date.now(),
    });
    const reply = await this.waitForInteraction(id);
    if (!reply || reply.action === "cancelled") {
      this.patchItem(id, { resolved: { label: "Cancelled" } } as Partial<ChatItem>);
      return askQuestionResponse("cancelled");
    }
    if (reply.action === "skipped") {
      this.patchItem(id, { resolved: { label: "Skipped" } } as Partial<ChatItem>);
      return askQuestionResponse("skipped", [], "User skipped questions");
    }
    const answers = reply.answers ?? [];
    this.patchItem(id, { resolved: { label: "Answered" } } as Partial<ChatItem>);
    return askQuestionResponse("answered", answers);
  }

  private async handleCreatePlan(params: unknown): Promise<unknown> {
    const parsed = parseCreatePlanRequest(params);
    if (!parsed) {
      return createPlanResponse("cancelled");
    }
    return this.presentPlanApproval({
      title: parsed.name,
      overview: parsed.overview,
      plan: parsed.plan,
      todos: parsed.todos,
      planUri: parsed.planUri,
      cursorShape: true,
    });
  }

  private async handleExitPlan(params: unknown): Promise<unknown> {
    const parsed = parseExitPlanRequest(params);
    let plan = parsed.plan;
    let planUri = parsed.planUri;
    if (!plan && this.sessionId) {
      const found = await findGrokPlanForSession(this.sessionId);
      if (found) {
        planUri = found;
        try {
          plan = await nodeFs.readFile(found, "utf8");
        } catch {
          plan = "";
        }
      }
    }
    const result = await this.presentPlanApproval({
      title: parsed.title,
      plan,
      todos: [],
      planUri,
      cursorShape: false,
    });
    return result;
  }

  private async presentPlanApproval(input: {
    title: string;
    overview?: string;
    plan: string;
    todos: { id: string; content: string; status: string }[];
    planUri?: string;
    cursorShape: boolean;
  }): Promise<unknown> {
    if (this.cancelling) {
      return input.cursorShape ? createPlanResponse("cancelled") : exitPlanResponse("quit");
    }
    const id = nextItemId("plan_approval");
    this.appendItem({
      kind: "plan_approval",
      id,
      title: input.title,
      plan: input.plan,
      todos: input.todos,
      ...(input.overview ? { overview: input.overview } : {}),
      ...(input.planUri ? { planUri: input.planUri } : {}),
      at: Date.now(),
    });
    if (input.planUri) {
      void this.onPlanFileLinked(input.planUri.replace(/^file:\/\//, ""), true);
    }
    const reply = await this.waitForInteraction(id);
    if (!reply || reply.action === "cancelled") {
      this.patchItem(id, { resolved: { label: "Cancelled" } } as Partial<ChatItem>);
      return input.cursorShape ? createPlanResponse("cancelled") : exitPlanResponse("quit");
    }
    if (reply.action === "rejected" || reply.action === "revise") {
      this.patchItem(id, { resolved: { label: "Changes requested" } } as Partial<ChatItem>);
      return input.cursorShape
        ? createPlanResponse("rejected", { reason: reply.feedback ?? "User requested changes" })
        : exitPlanResponse("revise", reply.feedback);
    }
    this.patchItem(id, { resolved: { label: "Accepted" } } as Partial<ChatItem>);
    return input.cursorShape
      ? createPlanResponse("accepted", input.planUri ? { planUri: input.planUri } : {})
      : exitPlanResponse("approve");
  }

  private async handleElicit(params: unknown): Promise<unknown> {
    const parsed = parseElicitRequest(params);
    if (!parsed) {
      return elicitResponse("cancel");
    }
    if (this.cancelling) {
      return elicitResponse("cancel");
    }
    const id = nextItemId("elicit");
    this.appendItem({
      kind: "elicitation",
      id,
      message: parsed.message,
      mode: parsed.mode,
      fields: parsed.fields,
      ...(parsed.url ? { url: parsed.url } : {}),
      at: Date.now(),
    });
    const reply = await this.waitForInteraction(id);
    if (!reply || reply.action === "cancelled") {
      this.patchItem(id, { resolved: { label: "Cancelled" } } as Partial<ChatItem>);
      return elicitResponse("cancel");
    }
    if (reply.action === "decline") {
      this.patchItem(id, { resolved: { label: "Declined" } } as Partial<ChatItem>);
      return elicitResponse("decline");
    }
    this.patchItem(id, { resolved: { label: "Submitted" } } as Partial<ChatItem>);
    return elicitResponse("accept", reply.content);
  }

  private waitForInteraction(id: string): Promise<InteractionReply | null> {
    return new Promise((resolve) => {
      this.pendingInteractions.set(id, resolve);
    });
  }

  private respondInteraction(id: string, reply: InteractionReply): void {
    const resolver = this.pendingInteractions.get(id);
    if (!resolver) {
      return;
    }
    this.pendingInteractions.delete(id);
    resolver(reply);
  }

  private resolveInteractions(reply: InteractionReply | null): void {
    for (const [id, resolver] of this.pendingInteractions) {
      this.pendingInteractions.delete(id);
      resolver(reply);
    }
  }
}

function promptUsageFromMeta(
  meta: Record<string, unknown> | undefined,
  contextWindow?: number,
): { used?: number; size?: number; inputTokens?: number; outputTokens?: number } | undefined {
  if (!meta) {
    return undefined;
  }
  const usage = (meta.usage ?? meta.tokenUsage ?? meta) as Record<string, unknown>;
  const input =
    typeof usage.inputTokens === "number"
      ? usage.inputTokens
      : typeof usage.input_tokens === "number"
        ? usage.input_tokens
        : typeof meta.inputTokens === "number"
          ? meta.inputTokens
          : undefined;
  const output =
    typeof usage.outputTokens === "number"
      ? usage.outputTokens
      : typeof usage.output_tokens === "number"
        ? usage.output_tokens
        : typeof meta.outputTokens === "number"
          ? meta.outputTokens
          : undefined;
  const total =
    typeof usage.totalTokens === "number"
      ? usage.totalTokens
      : typeof meta.totalTokens === "number"
        ? meta.totalTokens
        : undefined;
  const used =
    typeof usage.used === "number"
      ? usage.used
      : total ?? (input !== undefined && output !== undefined ? input + output : undefined);
  const size =
    typeof usage.size === "number"
      ? usage.size
      : typeof usage.contextSize === "number"
        ? usage.contextSize
        : typeof usage.context_window === "number"
          ? usage.context_window
          : contextWindow;
  if (used === undefined && size === undefined) {
    return undefined;
  }
  return { used, size, inputTokens: input, outputTokens: output };
}

function languageForPath(filePath: string): string {
  const extension = path.extname(filePath).replace(".", "").toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescriptreact",
    js: "javascript",
    jsx: "javascriptreact",
    json: "json",
    md: "markdown",
    py: "python",
    rs: "rust",
    go: "go",
    css: "css",
    html: "html",
    yml: "yaml",
    yaml: "yaml",
    sh: "shellscript",
  };
  return map[extension] ?? "plaintext";
}

function tabInputUri(input: vscode.TabInput): vscode.Uri | undefined {
  if (input instanceof vscode.TabInputText) {
    return input.uri;
  }
  if (input instanceof vscode.TabInputTextDiff) {
    return input.modified;
  }
  if (input instanceof vscode.TabInputCustom) {
    return input.uri;
  }
  return undefined;
}

function extensionVersion(context: vscode.ExtensionContext): string {
  const packageJson = context.extension?.packageJSON as { version?: string } | undefined;
  return packageJson?.version ?? "0.0.0";
}
