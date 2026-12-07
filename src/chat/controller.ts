import * as vscode from "vscode";
import * as path from "node:path";
import { existsSync } from "node:fs";
import { AcpClient } from "../acp/client.ts";
import { RequestCancelledError } from "../acp/jsonrpc.ts";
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
import { getConfig, workspaceCwd } from "../config.ts";
import {
  applyToolPatch,
  nextItemId,
  stringifyInput,
  type AssistantItem,
  type ChatItem,
  type ContextChip,
  type NoticeItem,
  type PermissionItem,
  type PlanItem,
  type ThinkingItem,
  type ToolDiff,
  type UserItem,
} from "./items.ts";
import type { HostMessage, SessionEntry, SessionSummary, ViewState, WebviewMessage } from "./protocol.ts";
import { chipToPromptSection, diagnosticsChip, fileChip, selectionChip } from "./context.ts";

type Sink = (message: HostMessage) => void | PromiseLike<boolean>;

const READ_ONLY_KINDS = new Set(["read", "search", "fetch", "think"]);

/**
 * Owns the ACP connection, the current session and the transcript, and is the
 * single source of truth for every chat view (sidebar + editor panels).
 */
export class ChatController implements vscode.Disposable {
  private client: AcpClient | undefined;
  private connectPromise: Promise<boolean> | undefined;
  private sessionId: string | null = null;
  private title = "New chat";
  private mode = "";
  private modes: SessionSummary["modes"] = [];
  private model = "";
  private models: SessionSummary["models"] = [];
  /** Undefined when the current model has no `fast` parameter. */
  private fast: boolean | undefined;
  private items: ChatItem[] = [];
  private readonly itemById = new Map<string, ChatItem>();
  private readonly toolByCallId = new Map<string, string>();
  private contexts: ContextChip[] = [];
  private sessions: SessionEntry[] = [];
  private busy = false;
  private connecting = false;
  private error: string | undefined;
  private activeAssistantId: string | undefined;
  private activeThinkingId: string | undefined;
  private activeUserId: string | undefined;
  private readonly pendingPermissions = new Map<string, (optionId: string | null) => void>();
  /** True between `session/cancel` and the end of that turn. */
  private cancelling = false;
  private readonly sinks = new Set<Sink>();
  private cancellation: vscode.CancellationTokenSource | undefined;
  private availableCommands: { name: string; description: string }[] = [];
  private disposed = false;

  private readonly context: vscode.ExtensionContext;
  private readonly log: vscode.LogOutputChannel;

  constructor(context: vscode.ExtensionContext, log: vscode.LogOutputChannel) {
    this.context = context;
    this.log = log;
  }

  /* ------------------------------ views --------------------------------- */

  addSink(sink: Sink): vscode.Disposable {
    this.sinks.add(sink);
    sink({ type: "state", state: this.getState() });
    if (getConfig().autoConnect && !this.client && !this.connecting) {
      void this.ensureReady();
    }
    return { dispose: () => this.sinks.delete(sink) };
  }

  getState(): ViewState {
    return {
      session: this.sessionSummary(),
      items: this.items,
      busy: this.busy,
      contexts: this.contexts,
      sessions: this.sessions,
      connecting: this.connecting,
      ...(this.error ? { error: this.error } : {}),
    };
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
      ...(this.fast === undefined ? {} : { fast: this.fast }),
    };
  }

  private post(message: HostMessage): void {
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

  private postState(): void {
    this.post({ type: "state", state: this.getState() });
  }

  private setBusy(busy: boolean): void {
    if (this.busy === busy) {
      return;
    }
    this.busy = busy;
    this.post({ type: "busy", busy });
    void vscode.commands.executeCommand("setContext", "cursorAgent.busy", busy);
  }

  /* ---------------------------- connection ------------------------------ */

  private get sessionKey(): string {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? "none";
    return `cursorAgent.lastSession:${folder}`;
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
    if (this.client && this.sessionId) {
      return true;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.connecting = true;
    this.error = undefined;
    this.postState();
    this.post({ type: "session", session: this.sessionSummary() });
    this.post({ type: "notice", level: "info", text: "Starting cursor-agent…" });

    // Keep the UI honest when the CLI is slow or wedged: report progress, then
    // give up with a retryable error instead of spinning forever.
    const slowTimer = setTimeout(() => {
      if (this.connecting) {
        this.post({
          type: "notice",
          level: "warn",
          text: "Still waiting for cursor-agent. Check Output → Cursor Agent for details.",
        });
      }
    }, 20_000);
    const giveUpTimer = setTimeout(() => {
      if (!this.connecting) {
        return;
      }
      this.log.error("cursor-agent did not respond within 180s; giving up on this attempt");
      this.disposeClient();
      this.connecting = false;
      this.fail(
        "cursor-agent did not respond. Run `cursor-agent login` if you are not signed in, then retry. See Output → Cursor Agent.",
      );
      this.postState();
    }, 180_000);

    this.connectPromise = this.connect().finally(() => {
      clearTimeout(slowTimer);
      clearTimeout(giveUpTimer);
      this.connecting = false;
      this.connectPromise = undefined;
      this.postState();
    });
    return this.connectPromise;
  }

  private async connect(): Promise<boolean> {
    const config = getConfig();
    const cwd = workspaceCwd();
    if (!cwd) {
      this.fail("Open a folder before using the agent.");
      return false;
    }

    const args = config.trustWorkspace ? [...config.acpArgs, "--trust"] : [...config.acpArgs];
    const client = new AcpClient({
      command: config.executable,
      args,
      cwd,
      env: config.env,
      clientInfo: { name: "vscode-cursor-agent", version: extensionVersion(this.context) },
      log: (level, message) => this.log[level](`[acp] ${message}`),
      onDiagnostic: (line) => {
        // The CLI blocks on its workspace-trust prompt when stdin is a pipe.
        // Fail fast instead of waiting for the initialize timeout.
        if (!config.trustWorkspace && /trust/i.test(line)) {
          this.log.warn(`cursor-agent is waiting for workspace trust: ${line}`);
          this.client?.dispose();
        }
      },
    });
    this.client = client;
    client.onSessionUpdate((envelope) => this.handleUpdate(envelope));
    client.onExit(() => this.handleAgentExit());
    client.setPermissionHandler((request) => this.askPermission(request));

    try {
      this.post({ type: "notice", level: "info", text: "Starting cursor-agent…" });
      await client.initialize();
      this.post({ type: "notice", level: "info", text: "Opening a Cursor Agent session…" });
      const restore = config.restoreLastSession ? this.lastSessionId() : undefined;
      if (restore) {
        try {
          this.log.info(`restoring session ${restore}`);
          await this.loadSessionInternal(restore, { silent: true });
          this.log.info(`restored session ${restore}`);
        } catch (error) {
          this.log.warn(`could not restore session ${restore}: ${String(error)}`);
          await this.createSession();
        }
      } else {
        await this.createSession();
      }
      this.error = undefined;
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.error(`agent startup failed: ${message}`);
      const authMethods = this.client?.initializeResult?.authMethods ?? [];
      const diagnostics = this.client?.diagnostics ?? "";
      const trustBlocked = /trust/i.test(diagnostics);
      this.disposeClient();
      if (trustBlocked) {
        this.fail(
          'cursor-agent is waiting for workspace trust. Open a terminal and run `cursor-agent` once to trust this folder, or enable "cursorAgent.trustWorkspace" and retry.',
        );
      } else {
        const hint = diagnostics
          ? ` cursor-agent said: ${diagnostics}`
          : authMethods.length > 0
            ? " You may need to sign in: run `cursor-agent login`."
            : "";
        this.fail(`Could not start the agent: ${message}.${hint}`);
      }
      return false;
    }
  }

  private handleAgentExit(): void {
    if (this.disposed) {
      return;
    }
    this.disposeClient();
    this.setBusy(false);
    this.resolvePermissions(null);
    this.addNotice("warn", "The agent process exited. Send a message to restart it.");
    this.postState();
  }

  private disposeClient(): void {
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

  /* ------------------------------ sessions ------------------------------ */

  async newSession(): Promise<void> {
    if (this.busy) {
      this.addNotice("warn", "Stop the current response before starting a new session.");
      return;
    }
    if (!(await this.ensureReady())) {
      return;
    }
    try {
      await this.createSession();
      this.postState();
    } catch (error) {
      this.fail(`Could not create a session: ${errorMessage(error)}`);
    }
  }

  private async createSession(): Promise<void> {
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
    this.applySessionState(response.modes, response.models, response.configOptions);
    this.persistSession(this.sessionId);
    this.log.info(`session ready: ${this.sessionId} (mode ${this.mode}, ${this.models.length} models)`);
    this.patchSession();

    const config = getConfig();
    if (config.mode !== this.mode && this.modes.some((mode) => mode.id === config.mode)) {
      await this.setMode(config.mode);
    }
    if (config.model && this.models.some((model) => model.modelId === config.model)) {
      await this.setModel(config.model);
    }
  }

  async loadSession(sessionId: string, options: { silent?: boolean } = {}): Promise<void> {
    if (!(await this.ensureReady())) {
      return;
    }
    await this.loadSessionInternal(sessionId, options);
  }

  /**
   * Load a session on the current connection. Used by `connect()` too, which is
   * why it must never call `ensureReady()` (that would await `connect()` itself).
   */
  private async loadSessionInternal(sessionId: string, options: { silent?: boolean } = {}): Promise<void> {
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
    this.resetTranscript();
    this.sessionId = sessionId;
    this.persistSession(sessionId);
    this.post({ type: "session", session: this.sessionSummary() });
    const response = await client.loadSession(sessionId, cwd);
    this.applySessionState(response.modes, response.models, response.configOptions);
    if (this.title === "New chat") {
      this.title = `Session ${sessionId.slice(0, 8)}`;
    }
    this.patchSession();
    this.postState();
  }

  async pickSession(): Promise<void> {
    if (!(await this.ensureReady())) {
      return;
    }
    const sessions = await this.refreshSessions();
    if (sessions.length === 0) {
      void vscode.window.showInformationMessage("Cursor Agent: no saved sessions for this workspace yet.");
      return;
    }
    const picked = await vscode.window.showQuickPick(
      sessions.map((session) => ({
        label: session.title || `Session ${session.sessionId.slice(0, 8)}`,
        description: session.updatedAt ? new Date(session.updatedAt).toLocaleString() : undefined,
        detail: session.sessionId,
        session,
      })),
      { title: "Resume a Cursor Agent session", placeHolder: "Select a session to load" },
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
      this.post({ type: "sessions", sessions: this.sessions });
    } catch (error) {
      this.log.warn(`session/list failed: ${errorMessage(error)}`);
    }
    return this.sessions;
  }

  private applySessionState(
    modes: { currentModeId: string; availableModes: { id: string; name: string; description?: string | null }[] } | undefined,
    models: { currentModelId: string; availableModels: { modelId: string; name: string }[] } | undefined,
    configOptions: SessionConfigOption[] | undefined,
  ): void {
    if (modes) {
      this.mode = modes.currentModeId;
      this.modes = modes.availableModes.map((mode) => ({
        id: mode.id,
        name: mode.name,
        ...(mode.description ? { description: mode.description } : {}),
      }));
    }
    if (models) {
      this.model = models.currentModelId;
      this.models = models.availableModels.map((model) => ({ modelId: model.modelId, name: model.name }));
    }
    this.applyConfigOptions(configOptions);
    this.syncFast();
  }

  private applyConfigOptions(configOptions: SessionConfigOption[] | undefined): void {
    for (const option of configOptions ?? []) {
      if (option.type !== "select" || typeof option.currentValue !== "string") {
        continue;
      }
      const values = flattenOptions(option).map((value) => value.value);
      if (option.id === "mode" || option.category === "mode") {
        this.mode = option.currentValue;
        this.modes = flattenOptions(option).map((value) => ({
          id: value.value,
          name: value.name,
          ...(value.description ? { description: value.description } : {}),
        }));
      } else if (option.id === "model" || option.category === "model") {
        this.model = option.currentValue;
        this.models = flattenOptions(option).map((value) => ({ modelId: value.value, name: value.name }));
        this.syncFast();
      }
      if (values.length === 0) {
        continue;
      }
    }
  }

  private patchSession(): void {
    this.post({ type: "session", session: this.sessionSummary() });
  }

  async setMode(modeId: string): Promise<void> {
    const client = this.client;
    if (!client || !this.sessionId) {
      return;
    }
    const previous = this.mode;
    this.mode = modeId;
    this.patchSession();
    try {
      await client.setMode(this.sessionId, modeId);
    } catch (error) {
      this.mode = previous;
      this.patchSession();
      this.addNotice("error", `Could not switch mode: ${errorMessage(error)}`);
    }
  }

  /** Cursor exposes per-model parameters inside the model id (`…[fast=true]`). */
  private static withFast(modelId: string, fast: boolean): string {
    if (/fast=(true|false)/.test(modelId)) {
      return modelId.replace(/fast=(true|false)/, `fast=${fast}`);
    }
    return modelId;
  }

  private syncFast(): void {
    const match = /fast=(true|false)/.exec(this.model);
    this.fast = match ? match[1] === "true" : undefined;
  }

  async setFast(enabled: boolean): Promise<void> {
    if (this.fast === undefined) {
      return;
    }
    const next = ChatController.withFast(this.model, enabled);
    if (next === this.model) {
      return;
    }
    const previous = this.model;
    this.model = next;
    this.fast = enabled;
    this.patchSession();
    const client = this.client;
    if (!client || !this.sessionId) {
      return;
    }
    try {
      await client.setModel(this.sessionId, next);
    } catch (error) {
      this.model = previous;
      this.syncFast();
      this.patchSession();
      this.addNotice("error", `Could not switch speed: ${errorMessage(error)}`);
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
    const next = desiredFast === undefined ? modelId : ChatController.withFast(modelId, desiredFast);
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

  async send(text: string): Promise<void> {
    const prompt = text.trim();
    if (prompt.length === 0) {
      return;
    }
    if (this.busy) {
      this.addNotice("warn", "The agent is still responding. Stop it first, or wait for it to finish.");
      return;
    }
    if (!(await this.ensureReady())) {
      return;
    }
    const client = this.client;
    const sessionId = this.sessionId;
    if (!client || !sessionId) {
      return;
    }

    const chips = this.contexts;
    this.contexts = [];
    this.post({ type: "contexts", contexts: this.contexts });

    const userItem: UserItem = {
      kind: "user",
      id: nextItemId("user"),
      text: prompt,
      contexts: chips.map((chip) => ({ label: chip.label, ...(chip.detail ? { detail: chip.detail } : {}) })),
      at: Date.now(),
    };
    this.appendItem(userItem);

    if (this.title === "New chat") {
      this.title = prompt.length > 60 ? `${prompt.slice(0, 57)}…` : prompt;
      this.patchSession();
    }

    this.cancelling = false;
    this.closeStreams();
    this.setBusy(true);
    const cancellation = new vscode.CancellationTokenSource();
    this.cancellation = cancellation;
    try {
      const response = await client.prompt(sessionId, this.buildBlocks(prompt, chips), cancellation.token);
      this.closeStreams();
      if (response.stopReason === "cancelled") {
        this.addNotice("info", "Response stopped.");
      } else if (response.stopReason === "refusal") {
        this.addNotice("warn", "The agent refused to continue this turn.");
      } else if (response.stopReason === "max_tokens") {
        this.addNotice("warn", "The agent hit its token limit for this turn.");
      }
      void this.refreshSessions();
    } catch (error) {
      this.closeStreams();
      if (error instanceof RequestCancelledError) {
        this.addNotice("info", "Response stopped.");
      } else {
        this.addNotice("error", `Request failed: ${errorMessage(error)}`);
      }
    } finally {
      if (this.cancellation === cancellation) {
        this.cancellation = undefined;
      }
      cancellation.dispose();
      this.setBusy(false);
      this.persistSession(this.sessionId);
      this.postState();
    }
  }

  async cancel(): Promise<void> {
    const client = this.client;
    const sessionId = this.sessionId;
    if (!client || !sessionId || !this.busy) {
      return;
    }
    this.cancelling = true;
    this.resolvePermissions(null);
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
      if (chip.kind === "file" && chip.path) {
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

  private resetTranscript(): void {
    this.items = [];
    this.itemById.clear();
    this.toolByCallId.clear();
    this.activeAssistantId = undefined;
    this.activeThinkingId = undefined;
    this.activeUserId = undefined;
    this.post({ type: "cleared" });
  }

  private appendItem(item: ChatItem): void {
    this.items.push(item);
    this.itemById.set(item.id, item);
    this.post({ type: "item.add", item });
  }

  private patchItem(id: string, patch: Partial<ChatItem>): void {
    const item = this.itemById.get(id);
    if (!item) {
      return;
    }
    Object.assign(item, patch);
    this.post({ type: "item.patch", id, patch });
  }

  private appendDelta(id: string, text: string): void {
    const item = this.itemById.get(id);
    if (!item || (item.kind !== "assistant" && item.kind !== "thinking")) {
      return;
    }
    (item as AssistantItem | ThinkingItem).text += text;
    this.post({ type: "item.delta", id, text });
  }

  private addNotice(level: NoticeItem["level"], text: string): void {
    this.appendItem({ kind: "notice", id: nextItemId("notice"), level, text, at: Date.now() });
  }

  private closeStreams(): void {
    if (this.activeAssistantId) {
      this.patchItem(this.activeAssistantId, { streaming: false } as Partial<ChatItem>);
      this.activeAssistantId = undefined;
    }
    if (this.activeThinkingId) {
      this.patchItem(this.activeThinkingId, { streaming: false } as Partial<ChatItem>);
      this.activeThinkingId = undefined;
    }
  }

  private handleUpdate(envelope: SessionUpdateEnvelope): void {
    if (this.sessionId && envelope.sessionId !== this.sessionId) {
      return;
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
          this.appendDeltaTo(this.activeUserId, text);
        } else {
          const item: UserItem = { kind: "user", id: nextItemId("user"), text, contexts: [], at: Date.now() };
          this.appendItem(item);
          this.activeUserId = item.id;
        }
        break;
      }
      case "agent_message_chunk": {
        this.activeUserId = undefined;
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
        this.appendDelta(this.activeAssistantId, text);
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
        this.appendDelta(this.activeThinkingId, text);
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
          this.patchSession();
        }
        break;
      }
      case "available_commands_update": {
        const commands = update.availableCommands;
        if (Array.isArray(commands)) {
          this.availableCommands = commands
            .map((command) => command as { name?: unknown; description?: unknown })
            .filter((command) => typeof command.name === "string")
            .map((command) => ({ name: String(command.name), description: String(command.description ?? "") }));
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
      case "usage_update":
      case "compaction_update":
      case "compaction_summary_chunk":
      case "subagent_update":
      case "session_message":
      case "session_message_chunk":
      case "plan_removed":
        this.log.debug(`ignoring session update: ${kind}`);
        break;
      default:
        this.log.debug(`unknown session update: ${kind}`);
        break;
    }
  }

  private appendDeltaTo(id: string, text: string): void {
    const item = this.itemById.get(id);
    if (!item || item.kind !== "user") {
      return;
    }
    item.text += text;
    this.post({ type: "item.delta", id, text });
  }

  private closeThinking(): void {
    if (this.activeThinkingId) {
      this.patchItem(this.activeThinkingId, { streaming: false } as Partial<ChatItem>);
      this.activeThinkingId = undefined;
    }
  }

  private upsertTool(call: ToolCall | (ToolCallUpdate & { toolCallId: string }), isUpdate = false): void {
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
        });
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
  }

  private applyPlan(entries: PlanEntry[] | undefined): void {
    if (!entries || entries.length === 0) {
      return;
    }
    const existing = this.items.find((item): item is PlanItem => item.kind === "plan");
    const mapped = entries.map((entry) => ({
      content: String(entry.content ?? ""),
      priority: String(entry.priority ?? "medium"),
      status: String(entry.status ?? "pending"),
    }));
    if (existing) {
      this.patchItem(existing.id, { entries: mapped } as Partial<ChatItem>);
    } else {
      this.appendItem({ kind: "plan", id: nextItemId("plan"), entries: mapped, at: Date.now() });
    }
  }

  /* ---------------------------- permissions ----------------------------- */

  private async askPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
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

    const id = nextItemId("perm");
    const item: PermissionItem = {
      kind: "permission",
      id,
      title: String(request.toolCall.title ?? "Permission required"),
      toolKind: kind,
      ...(stringifyInput(request.toolCall.rawInput) ? { detail: stringifyInput(request.toolCall.rawInput) } : {}),
      options: request.options.map((option) => ({ optionId: option.optionId, name: option.name, kind: option.kind })),
      at: Date.now(),
    };
    this.appendItem(item);

    return new Promise<RequestPermissionResponse>((resolve) => {
      this.pendingPermissions.set(id, (optionId) => {
        if (optionId === null) {
          this.patchItem(id, { resolved: { optionId: "", label: "Cancelled" } } as Partial<ChatItem>);
          resolve({ outcome: { outcome: "cancelled" } });
          return;
        }
        const chosen = request.options.find((option) => option.optionId === optionId);
        this.patchItem(id, {
          resolved: { optionId, label: chosen?.name ?? optionId },
        } as Partial<ChatItem>);
        resolve({ outcome: { outcome: "selected", optionId } });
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
    const editor = vscode.window.activeTextEditor;
    const picked = await vscode.window.showQuickPick(
      [
        { label: "$(selection) Selection", value: "selection", enabled: Boolean(editor && !editor.selection.isEmpty) },
        { label: "$(file) Active file", value: "file", enabled: Boolean(editor) },
        { label: "$(warning) Diagnostics", value: "diagnostics", enabled: true },
      ].map((entry) => ({ label: entry.enabled ? entry.label : `${entry.label} (unavailable)`, value: entry.value })),
      { title: "Attach context to the Cursor Agent chat" },
    );
    if (!picked) {
      return;
    }
    if (picked.value === "selection") {
      this.addSelectionFromEditor(editor);
    } else if (picked.value === "file") {
      this.addFile(undefined, editor);
    } else {
      await this.addDiagnostics(editor?.document.uri);
    }
  }

  /** `@` in the composer: pick a workspace file, attach it and insert a mention. */
  async pickFile(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const files = await vscode.workspace.findFiles("**/*", "**/{node_modules,.git,dist,out,build}/**", 4000);
    const picked = await vscode.window.showQuickPick(
      files
        .map((uri) => ({
          label: path.basename(uri.fsPath),
          description: vscode.workspace.asRelativePath(uri, false),
          uri,
        }))
        .sort((a, b) => a.description.localeCompare(b.description)),
      {
        title: "Attach a file to the Cursor Agent chat",
        placeHolder: "Type to search workspace files",
        matchOnDescription: true,
        ignoreFocusOut: true,
      },
    );
    if (!picked) {
      this.post({ type: "insertText", text: "@" });
      return;
    }
    this.addContext(fileChip(picked.uri, editor));
    this.post({
      type: "insertText",
      text: `@${vscode.workspace.asRelativePath(picked.uri, false)} `,
    });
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
        void this.send(message.text);
        break;
      case "cancel":
        void this.cancel();
        break;
      case "newSession":
        void this.newSession();
        break;
      case "loadSession":
        void this.loadSession(message.sessionId).catch((error) => this.fail(errorMessage(error)));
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
        void this.pickFile();
        break;
      case "permission":
        this.respondPermission(message.id, message.optionId);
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
      case "removeContext":
        this.removeContext(message.id);
        break;
      case "attach":
        void this.attachViaQuickPick();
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
      case "openSettings":
        void vscode.commands.executeCommand("workbench.action.openSettings", "@ext:znikot.cursor-agent-cli");
        break;
    }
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
    try {
      const language = languageForPath(diff.path);
      const left = await vscode.workspace.openTextDocument({
        content: diff.oldText ?? "",
        language,
      });
      // Prefer the real file on the right so the diff tracks the editor buffer.
      const right = existsSync(diff.path)
        ? vscode.Uri.file(diff.path)
        : (await vscode.workspace.openTextDocument({ content: diff.newText, language })).uri;
      await vscode.commands.executeCommand(
        "vscode.diff",
        left.uri,
        right,
        `${path.basename(diff.path)} (Cursor Agent)`,
        { preview: true },
      );
    } catch (error) {
      this.log.warn(`could not open diff: ${errorMessage(error)}`);
    }
  }

  /** Open (or reveal) a file the agent read, edited or that the user attached. */
  async openFile(filePath: string, line?: number, endLine?: number): Promise<void> {
    const absolute = path.isAbsolute(filePath)
      ? filePath
      : path.join(workspaceCwd() ?? "", filePath.replace(/^[\.\/\\]+/, ""));
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(absolute));
      const editor = await vscode.window.showTextDocument(document, {
        preview: true,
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
      this.log.warn(`could not open ${absolute}: ${errorMessage(error)}`);
      void vscode.window.showWarningMessage(`Cursor Agent: cannot open ${absolute}.`);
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
    this.disposeClient();
    this.error = undefined;
    this.postState();
  }

  dispose(): void {
    this.disposed = true;
    this.resolvePermissions(null);
    this.cancellation?.dispose();
    this.disposeClient();
    this.sinks.clear();
  }
}

function contentText(content: unknown): string | undefined {
  if (typeof content === "string") {
    return content;
  }
  if (content && typeof content === "object") {
    const record = content as { type?: string; text?: unknown };
    if (typeof record.text === "string") {
      return record.text;
    }
  }
  return undefined;
}

function flattenOptions(option: SessionConfigOption): { value: string; name: string; description?: string }[] {
  const groups = option.options ?? [];
  const flat: { value: string; name: string; description?: string }[] = [];
  for (const entry of groups) {
    if ("group" in entry) {
      flat.push(...entry.options.map((value) => ({ value: value.value, name: value.name, ...(value.description ? { description: value.description } : {}) })));
    } else if ("value" in entry) {
      flat.push({ value: entry.value, name: entry.name, ...(entry.description ? { description: entry.description } : {}) });
    }
  }
  return flat;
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extensionVersion(context: vscode.ExtensionContext): string {
  const packageJson = context.extension?.packageJSON as { version?: string } | undefined;
  return packageJson?.version ?? "0.0.0";
}
