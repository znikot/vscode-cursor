import { spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

interface RpcMessage {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export class RpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

export class RequestCancelledError extends Error {
  constructor(message = "Request cancelled") {
    super(message);
    this.name = "RequestCancelledError";
  }
}

export interface RequestOptions {
  timeoutMs?: number;
  token?: { isCancellationRequested: boolean; onCancellationRequested(listener: () => void): { dispose(): void } };
}

export type RequestHandler = (params: unknown) => Promise<unknown> | unknown;
export type NotificationHandler = (method: string, params: unknown) => void;

export interface ConnectionOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  onLog?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
  /** Called for non-JSON stdout lines (banners, trust prompts, …). */
  onStdoutText?: (line: string) => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
  cleanup?: () => void;
}

const MAX_LINE_BYTES = 64 * 1024 * 1024;

/**
 * JSON-RPC 2.0 over a newline-delimited stdio transport — the ACP wire format.
 * Handles client->agent requests, agent->client requests and notifications.
 */
export class JsonRpcConnection {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number | string, Pending>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly notificationHandlers: NotificationHandler[] = [];
  private readonly exitListeners: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];
  private nextId = 1;
  private buffer = "";
  private closed = false;

  private readonly options: ConnectionOptions;

  constructor(options: ConnectionOptions) {
    this.options = options;
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      // Own process group on POSIX so disposal can terminate the whole tree.
      detached: process.platform !== "win32",
    });

    const stdout = this.child.stdout as Readable | null;
    const stderr = this.child.stderr as Readable | null;

    stdout?.setEncoding("utf8");
    stdout?.on("data", (chunk: string) => this.onData(chunk));
    stderr?.setEncoding("utf8");
    stderr?.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) {
          this.options.onLog?.("debug", line.trimEnd());
        }
      }
    });

    this.child.on("error", (error) => {
      this.options.onLog?.("error", `agent process error: ${error.message}`);
      this.failAll(new RpcError(-32000, `agent process error: ${error.message}`));
    });

    this.child.on("exit", (code, signal) => {
      this.closed = true;
      this.failAll(new RpcError(-32000, `agent exited (code ${code ?? "null"}${signal ? `, ${signal}` : ""})`));
      for (const listener of this.exitListeners) {
        listener(code, signal);
      }
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get isClosed(): boolean {
    return this.closed || this.child.exitCode !== null;
  }

  onRequest(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(handler: NotificationHandler): void {
    this.notificationHandlers.push(handler);
  }

  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    this.exitListeners.push(listener);
  }

  request<T = unknown>(method: string, params?: unknown, options: RequestOptions = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(new RpcError(-32000, "agent connection is closed"));
    }
    const id = this.nextId++;
    const message: RpcMessage = { jsonrpc: "2.0", id, method, params };

    const promise = new Promise<T>((resolve, reject) => {
      const pending: Pending = {
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      if (options.timeoutMs) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          void this.notify("$/cancel_request", { requestId: id });
          reject(new RpcError(-32001, `Request "${method}" timed out`));
        }, options.timeoutMs);
      }
      if (options.token) {
        const subscription = options.token.onCancellationRequested(() => {
          if (this.pending.delete(id)) {
            void this.notify("$/cancel_request", { requestId: id });
            reject(new RequestCancelledError());
          }
        });
        pending.cleanup = () => subscription.dispose();
      }
      this.pending.set(id, pending);
      this.write(message);
    });

    return promise;
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) {
      return;
    }
    this.write({ jsonrpc: "2.0", method, params });
  }

  private write(message: RpcMessage): void {
    const stdin = this.child.stdin as Writable | null;
    if (!stdin || stdin.destroyed) {
      return;
    }
    const payload = JSON.stringify(message);
    if (payload.length > MAX_LINE_BYTES) {
      this.options.onLog?.("error", `dropping oversized message (${payload.length} bytes) for ${message.method ?? "response"}`);
      return;
    }
    stdin.write(`${payload}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line.length > 0) {
        this.dispatch(line);
      }
      index = this.buffer.indexOf("\n");
    }
  }

  private dispatch(line: string): void {
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      this.options.onLog?.("warn", `ignoring non-JSON line from agent: ${line.slice(0, 500)}`);
      this.options.onStdoutText?.(line);
      return;
    }

    // Response to one of our requests.
    if (message.id !== undefined && message.id !== null && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.cleanup?.();
      if (message.error) {
        pending.reject(new RpcError(message.error.code, message.error.message, message.error.data));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    // Agent -> client request.
    if (typeof message.method === "string" && message.id !== undefined && message.id !== null) {
      const handler = this.requestHandlers.get(message.method);
      if (!handler) {
        this.write({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: `Method not supported: ${message.method}` },
        });
        return;
      }
      Promise.resolve()
        .then(() => handler(message.params))
        .then((result) => this.write({ jsonrpc: "2.0", id: message.id, result: result ?? null }))
        .catch((error: unknown) => {
          const message2 = error instanceof Error ? error.message : String(error);
          this.options.onLog?.("warn", `handler for ${message.method} failed: ${message2}`);
          this.write({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: message2 },
          });
        });
      return;
    }

    // Agent -> client notification.
    if (typeof message.method === "string") {
      for (const handler of this.notificationHandlers) {
        try {
          handler(message.method, message.params);
        } catch (error) {
          this.options.onLog?.("warn", `notification handler failed: ${String(error)}`);
        }
      }
    }
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.cleanup?.();
      pending.reject(error);
    }
  }

  /** Terminate the agent process (and its group on POSIX). */
  dispose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.failAll(new RpcError(-32000, "agent connection disposed"));
    try {
      const pid = this.child.pid;
      if (process.platform === "win32") {
        if (pid !== undefined) {
          spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
        }
      } else if (pid !== undefined) {
        process.kill(-pid, "SIGTERM");
        setTimeout(() => {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }, 2000).unref();
      }
    } catch {
      /* already gone */
    }
  }
}
