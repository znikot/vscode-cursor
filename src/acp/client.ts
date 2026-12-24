import * as nodeFs from "node:fs/promises";
import { statSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { JsonRpcConnection, type RequestOptions } from "./jsonrpc.ts";
import type {
  ContentBlock,
  InitializeResponse,
  ListSessionsResponse,
  LoadSessionResponse,
  NewSessionResponse,
  PromptResponse,
  ReadTextFileRequest,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionInfo,
  SessionUpdateEnvelope,
  WriteTextFileRequest,
} from "./protocol.ts";

export interface ClientInfo {
  name: string;
  version: string;
}

export interface AcpClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  clientInfo: ClientInfo;
  log: (level: "debug" | "info" | "warn" | "error", message: string) => void;
  /** Max bytes echoed per terminal/output poll. */
  terminalOutputLimit?: number;
  /** Called for non-protocol output the CLI prints (trust prompts, errors). */
  onDiagnostic?: (line: string) => void;
}

type PermissionHandler = (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
type ClientRequestHandler = (params: unknown) => Promise<unknown> | unknown;

/** First `session/new` in a large workspace can take several minutes while Cursor indexes. */
export const SESSION_NEW_TIMEOUT_MS = 300_000;

/** `session/load` replays full history; on remote workspaces this can exceed quick UI timeouts. */
export const SESSION_LOAD_TIMEOUT_MS = 300_000;

/** Tool-heavy turns can run a long time; still cap so a wedged RPC cannot hold `busy` forever. */
export const SESSION_PROMPT_TIMEOUT_MS = 30 * 60_000;

/**
 * ACP client that owns one `cursor-agent acp` process. Implements the
 * client-side half of the protocol: file system, terminals and permissions.
 */
export class AcpClient {
  private readonly connection: JsonRpcConnection;
  private readonly terminals = new TerminalManager();
  private readonly updateListeners: ((envelope: SessionUpdateEnvelope) => void)[] = [];
  private readonly cursorUpdateTodosListeners: ((params: unknown) => void)[] = [];
  private readonly cursorNoticeListeners: ((method: string, params: unknown) => void)[] = [];
  private readonly clientRequestHandlers = new Map<string, ClientRequestHandler>();
  private readonly recentOutput: string[] = [];
  private readonly exitListeners: (() => void)[] = [];
  private permissionHandler: PermissionHandler | undefined;
  private initResult: InitializeResponse | undefined;

  private readonly options: AcpClientOptions;

  constructor(options: AcpClientOptions) {
    this.options = options;
    this.connection = new JsonRpcConnection({
      command: options.command,
      args: options.args,
      cwd: options.cwd,
      env: options.env,
      onLog: options.log,
      onStdoutText: (line) => {
        this.recentOutput.push(line);
        if (this.recentOutput.length > 5) {
          this.recentOutput.shift();
        }
        this.options.onDiagnostic?.(line);
      },
    });

    // --- file system -------------------------------------------------------
    this.connection.onRequest("fs/read_text_file", async (params) => {
      const request = params as ReadTextFileRequest;
      return { content: await readFileSlice(request) };
    });

    this.connection.onRequest("fs/write_text_file", async (params) => {
      const request = params as WriteTextFileRequest;
      await nodeFs.mkdir(nodeFsDirname(request.path), { recursive: true });
      await nodeFs.writeFile(request.path, request.content, "utf8");
      this.options.log("info", `agent wrote ${request.path} (${request.content.length} chars)`);
      return null;
    });

    // --- terminals ---------------------------------------------------------
    this.connection.onRequest("terminal/create", async (params) => {
      const request = params as {
        command: string;
        args?: string[];
        cwd?: string | null;
        env?: { name: string; value: string }[];
        outputByteLimit?: number | null;
      };
      return { terminalId: this.terminals.create(request, this.options.terminalOutputLimit) };
    });
    this.connection.onRequest("terminal/output", async (params) => {
      const request = params as { terminalId: string };
      return this.terminals.output(request.terminalId, this.options.terminalOutputLimit);
    });
    this.connection.onRequest("terminal/wait_for_exit", async (params) => {
      const request = params as { terminalId: string };
      return this.terminals.waitForExit(request.terminalId);
    });
    this.connection.onRequest("terminal/kill", async (params) => {
      const request = params as { terminalId: string };
      this.terminals.kill(request.terminalId);
      return null;
    });
    this.connection.onRequest("terminal/release", async (params) => {
      const request = params as { terminalId: string };
      this.terminals.release(request.terminalId);
      return null;
    });

    // --- permissions -------------------------------------------------------
    this.connection.onRequest("session/request_permission", async (params) => {
      const request = params as RequestPermissionRequest;
      if (!this.permissionHandler) {
        return { outcome: { outcome: "cancelled" } } satisfies RequestPermissionResponse;
      }
      return this.permissionHandler(request);
    });

    // --- session updates ---------------------------------------------------
    this.connection.onNotification((method, params) => {
      if (method === "session/update") {
        const envelope = params as SessionUpdateEnvelope;
        for (const listener of this.updateListeners) {
          listener(envelope);
        }
        return;
      }
      if (method === "cursor/update_todos") {
        for (const listener of this.cursorUpdateTodosListeners) {
          listener(params);
        }
        return;
      }
      if (method === "cursor/task" || method === "cursor/generate_image" || method === "x.ai/mcp/elicit_completed") {
        for (const listener of this.cursorNoticeListeners) {
          listener(method, params);
        }
        return;
      }
      this.options.log("debug", `unhandled agent notification: ${method}`);
    });

    this.connection.onExit(() => {
      this.terminals.disposeAll();
      for (const listener of this.exitListeners) {
        listener();
      }
    });
  }

  get initializeResult(): InitializeResponse | undefined {
    return this.initResult;
  }

  /** Recent non-protocol output from the CLI (trust prompts, banners, …). */
  get diagnostics(): string {
    return this.recentOutput.join("\n").trim();
  }

  get connectionClosed(): boolean {
    return this.connection.isClosed;
  }

  onSessionUpdate(listener: (envelope: SessionUpdateEnvelope) => void): void {
    this.updateListeners.push(listener);
  }

  onCursorUpdateTodos(listener: (params: unknown) => void): void {
    this.cursorUpdateTodosListeners.push(listener);
  }

  onCursorNotice(listener: (method: string, params: unknown) => void): void {
    this.cursorNoticeListeners.push(listener);
  }

  /** Register a blocking client method. Unknown methods still return Method not supported. */
  onClientRequest(method: string, handler: ClientRequestHandler): void {
    this.clientRequestHandlers.set(method, handler);
    this.connection.onRequest(method, handler);
  }

  onExit(listener: () => void): void {
    this.exitListeners.push(listener);
  }

  setPermissionHandler(handler: PermissionHandler): void {
    this.permissionHandler = handler;
  }

  async initialize(): Promise<InitializeResponse> {
    this.initResult = await this.connection.request<InitializeResponse>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
          elicitation: { form: {}, url: {} },
          _meta: { parameterizedModelPicker: true },
        },
        clientInfo: this.options.clientInfo,
      },
      { timeoutMs: 20_000 },
    );
    this.options.log(
      "info",
      `agent initialized (protocol ${this.initResult.protocolVersion}, loadSession=${Boolean(this.initResult.agentCapabilities?.loadSession)})`,
    );
    return this.initResult;
  }

  async newSession(cwd: string): Promise<NewSessionResponse> {
    return this.connection.request<NewSessionResponse>(
      "session/new",
      { cwd, mcpServers: [] },
      { timeoutMs: SESSION_NEW_TIMEOUT_MS },
    );
  }

  async resumeSession(
    sessionId: string,
    cwd: string,
    options: { token?: RequestOptions["token"] } = {},
  ): Promise<LoadSessionResponse> {
    return this.connection.request<LoadSessionResponse>(
      "session/resume",
      { sessionId, cwd, mcpServers: [] },
      { timeoutMs: SESSION_LOAD_TIMEOUT_MS, token: options.token },
    );
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.connection.request("session/close", { sessionId }, { timeoutMs: 10_000 });
  }

  // AI-assisted: standard ACP session delete when the agent advertises sessionCapabilities.delete
  async deleteSession(sessionId: string): Promise<void> {
    await this.connection.request("session/delete", { sessionId }, { timeoutMs: 20_000 });
  }

  // AI-assisted: Grok Build 2.0.25 deletes history through the _x.ai/session/delete extension method
  async deleteGrokSession(sessionId: string): Promise<void> {
    const result = await this.connection.request<{ success?: boolean }>(
      "_x.ai/session/delete",
      { sessionId },
      { timeoutMs: 20_000 },
    );
    if (result?.success === false) {
      throw new Error("Grok Build could not delete the session.");
    }
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    options: { token?: RequestOptions["token"] } = {},
  ): Promise<LoadSessionResponse> {
    return this.connection.request<LoadSessionResponse>(
      "session/load",
      { sessionId, cwd, mcpServers: [] },
      { timeoutMs: SESSION_LOAD_TIMEOUT_MS, token: options.token },
    );
  }

  async listSessions(cwd: string): Promise<SessionInfo[]> {
    const response = await this.connection.request<ListSessionsResponse>(
      "session/list",
      { cwd },
      { timeoutMs: 20_000 },
    );
    return response.sessions ?? [];
  }

  async prompt(sessionId: string, prompt: ContentBlock[], token: RequestOptions["token"]): Promise<PromptResponse> {
    return this.connection.request<PromptResponse>(
      "session/prompt",
      { sessionId, prompt },
      { token, timeoutMs: SESSION_PROMPT_TIMEOUT_MS },
    );
  }

  async cancel(sessionId: string): Promise<void> {
    await this.connection.notify("session/cancel", { sessionId });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.connection.request("session/set_mode", { sessionId, modeId }, { timeoutMs: 10_000 });
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.connection.request("session/set_model", { sessionId, modelId }, { timeoutMs: 10_000 });
  }

  async setConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<SessionConfigOption[]> {
    const response = await this.connection.request<{ configOptions?: SessionConfigOption[] }>(
      "session/set_config_option",
      { sessionId, configId, value },
      { timeoutMs: 10_000 },
    );
    return response.configOptions ?? [];
  }

  async authenticate(methodId: string): Promise<void> {
    await this.connection.request("authenticate", { methodId }, { timeoutMs: 120_000 });
  }

  revealTerminalOutput(terminalId: string): { output: string; truncated: boolean } | undefined {
    if (!this.terminals.has(terminalId)) {
      return undefined;
    }
    const limit = this.options.terminalOutputLimit ?? 512 * 1024;
    return this.terminals.output(terminalId, limit);
  }

  dispose(): void {
    this.terminals.disposeAll();
    this.connection.dispose();
  }
}

function nodeFsDirname(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const index = normalized.search(/[\\/][^\\/]*$/);
  return index <= 0 ? "." : normalized.slice(0, index);
}

async function readFileSlice(request: ReadTextFileRequest): Promise<string> {
  if (!statSync(request.path, { throwIfNoEntry: false })) {
    throw new Error(`File not found: ${request.path}`);
  }
  let content = await nodeFs.readFile(request.path, "utf8");
  const line = request.line ?? null;
  const limit = request.limit ?? null;
  if (line !== null || limit !== null) {
    const lines = content.split("\n");
    const start = Math.max(0, (line ?? 1) - 1);
    const end = limit === null ? undefined : start + Math.max(0, limit);
    content = lines.slice(start, end).join("\n");
  }
  return content;
}

/* ------------------------------- terminals -------------------------------- */

interface TerminalEntry {
  child: ChildProcess;
  buffer: string;
  truncated: boolean;
  exit: { exitCode: number | null; signal: string | null } | undefined;
  waiters: ((status: { exitCode: number | null; signal: string | null }) => void)[];
  limit: number;
}

class TerminalManager {
  private readonly terminals = new Map<string, TerminalEntry>();
  private nextId = 1;

  create(
    request: {
      command: string;
      args?: string[];
      cwd?: string | null;
      env?: { name: string; value: string }[];
      outputByteLimit?: number | null;
    },
    defaultLimit = 512 * 1024,
  ): string {
    const id = `term-${this.nextId++}`;
    const env = { ...process.env };
    for (const entry of request.env ?? []) {
      env[entry.name] = entry.value;
    }
    const child = spawn(request.command, request.args ?? [], {
      cwd: request.cwd ?? undefined,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      shell: false,
    });

    const entry: TerminalEntry = {
      child,
      buffer: "",
      truncated: false,
      exit: undefined,
      waiters: [],
      limit: request.outputByteLimit ?? defaultLimit,
    };

    const append = (text: string): void => {
      entry.buffer += text;
      if (entry.buffer.length > entry.limit) {
        entry.buffer = entry.buffer.slice(-entry.limit);
        entry.truncated = true;
      }
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", append);
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", append);

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      entry.exit = { exitCode: code, signal: signal ?? null };
      for (const waiter of entry.waiters.splice(0)) {
        waiter(entry.exit);
      }
    };
    child.on("exit", finish);
    child.on("error", (error) => {
      append(`\n[terminal error] ${error.message}`);
      finish(null, null);
    });

    this.terminals.set(id, entry);
    return id;
  }

  has(id: string): boolean {
    return this.terminals.has(id);
  }

  output(
    id: string,
    limit = 512 * 1024,
  ): { output: string; truncated: boolean; exitStatus?: { exitCode: number | null; signal: string | null } } {
    const entry = this.terminals.get(id);
    if (!entry) {
      return { output: "", truncated: false };
    }
    const output = entry.buffer.slice(-limit);
    return {
      output,
      truncated: entry.truncated || output.length < entry.buffer.length,
      ...(entry.exit ? { exitStatus: entry.exit } : {}),
    };
  }

  async waitForExit(id: string): Promise<{ exitCode: number | null; signal: string | null }> {
    const entry = this.terminals.get(id);
    if (!entry) {
      return { exitCode: null, signal: null };
    }
    if (entry.exit) {
      return entry.exit;
    }
    return new Promise((resolve) => entry.waiters.push(resolve));
  }

  kill(id: string): void {
    const entry = this.terminals.get(id);
    if (!entry) {
      return;
    }
    try {
      if (entry.child.pid !== undefined && process.platform !== "win32") {
        process.kill(-entry.child.pid, "SIGTERM");
      } else {
        entry.child.kill("SIGTERM");
      }
    } catch {
      /* already gone */
    }
  }

  release(id: string): void {
    const entry = this.terminals.get(id);
    if (!entry) {
      return;
    }
    this.kill(id);
    this.terminals.delete(id);
  }

  disposeAll(): void {
    for (const id of [...this.terminals.keys()]) {
      this.release(id);
    }
  }
}
