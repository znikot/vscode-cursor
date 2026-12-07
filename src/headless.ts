import * as vscode from "vscode";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

type AgentProcess = ChildProcessByStdio<null, Readable, Readable>;
import { buildPrintArgs, formatCommandLine, type AgentLaunchOptions } from "./agentArgs.ts";
import { getConfig } from "./config.ts";
import { LineBuffer, parseStreamLine, type StreamEvent } from "./streamParser.ts";

export interface HeadlessRunOptions {
  prompt: string;
  cwd: string;
  overrides?: Partial<AgentLaunchOptions>;
  onEvent?: (event: StreamEvent) => void;
}

export interface HeadlessRunResult {
  ok: boolean;
  cancelled: boolean;
  exitCode: number | null;
  sessionId?: string;
  text?: string;
  durationMs?: number;
}

/**
 * Runs the agent non-interactively (`--print`), streaming structured events
 * into the output channel. Exactly one run is allowed at a time.
 */
export class HeadlessRunner implements vscode.Disposable {
  private current: { child: AgentProcess; cancel: () => void } | undefined;
  private cancellation: vscode.CancellationTokenSource | undefined;

  constructor(
    private readonly log: vscode.LogOutputChannel,
    private readonly onStateChange: () => void,
  ) {}

  get isRunning(): boolean {
    return this.current !== undefined;
  }

  /** Cancel the running process group, if any. Returns whether something was cancelled. */
  cancel(): boolean {
    if (!this.current) {
      return false;
    }
    this.cancellation?.cancel();
    this.current.cancel();
    return true;
  }

  async run(options: HeadlessRunOptions): Promise<HeadlessRunResult> {
    if (this.current) {
      throw new Error("A headless agent run is already in progress.");
    }

    const config = getConfig();
    const launchOptions: AgentLaunchOptions = {
      ...options.overrides,
      prompt: options.prompt,
    };
    const args = buildPrintArgs(
      { args: config.extraArgs, mode: config.mode, model: config.model || undefined, ...launchOptions },
      config.headlessOutputFormat,
    );

    this.log.info(`Headless run: ${formatCommandLine(config.executable, args)} (cwd: ${options.cwd})`);

    const child = spawn(config.executable, args, {
      cwd: options.cwd,
      env: { ...process.env, ...config.env },
      stdio: ["ignore", "pipe", "pipe"],
      // Detach on POSIX so we can terminate the whole process group.
      detached: process.platform !== "win32",
    });

    const cancellation = new vscode.CancellationTokenSource();
    this.cancellation = cancellation;
    const token = cancellation.token;
    const buffers = new LineBuffer();
    const stderrLines: string[] = [];
    let sessionId: string | undefined;
    let finalText: string | undefined;
    let durationMs: number | undefined;
    let cancelled = false;
    let settled = false;

    const stop = (): void => {
      if (settled) {
        return;
      }
      kill(child);
    };

    const cancelDisposable = token.onCancellationRequested(() => {
      cancelled = true;
      stop();
    });

    this.current = { child, cancel: stop };
    this.onStateChange();

    const handle = (line: string): void => {
      const event = parseStreamLine(line);
      if (!event) {
        return;
      }
      options.onEvent?.(event);
      switch (event.kind) {
        case "init":
          sessionId ??= event.sessionId;
          this.log.info(`Session ${event.sessionId ?? "?"} · model ${event.model ?? "default"} · ${event.cwd ?? ""}`);
          break;
        case "thinking":
          // Deltas are noisy in a log view: keep them at trace level only.
          this.log.trace(`thinking: ${event.text}`);
          break;
        case "thinkingDone":
          this.log.trace("thinking: done");
          break;
        case "message":
          if (event.text.trim().length > 0) {
            if (event.role === "user") {
              this.log.info(`> ${event.text.trim()}`);
            } else {
              this.log.info(event.text.trim());
              finalText = event.text.trim();
            }
          }
          break;
        case "tool":
          this.log.info(
            `[tool] ${event.name}${event.detail ? ` ${event.detail}` : ""} ${event.status === "completed" ? "✓" : "…"}`,
          );
          break;
        case "result":
          sessionId ??= event.sessionId;
          if (typeof event.durationMs === "number") {
            durationMs = event.durationMs;
          }
          if (event.error) {
            this.log.error(event.error);
          }
          break;
        case "raw":
          this.log.trace(event.line);
          break;
      }
    };

    const result = new Promise<HeadlessRunResult>((resolve) => {
      const finish = (code: number | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        cancelDisposable.dispose();
        this.current = undefined;
        cancellation.dispose();
        if (this.cancellation === cancellation) {
          this.cancellation = undefined;
        }
        this.onStateChange();

        const ok = !cancelled && code === 0;
        if (!ok) {
          const stderr = stderrLines.join("\n").trim();
          if (stderr) {
            this.log.error(stderr);
          }
          this.log.error(`Headless run failed (exit code ${code ?? "null"}${cancelled ? ", cancelled" : ""}).`);
        } else {
          this.log.info(`Headless run finished in ${durationMs ?? 0}ms.`);
        }
        resolve({ ok, cancelled, exitCode: code, sessionId, text: finalText, durationMs });
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        for (const line of buffers.push(chunk)) {
          handle(line);
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        for (const line of chunk.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed.length === 0) {
            continue;
          }
          stderrLines.push(trimmed);
          if (stderrLines.length > 200) {
            stderrLines.shift();
          }
          this.log.warn(trimmed);
        }
      });

      child.on("error", (error) => {
        this.log.error(`Unable to start "${config.executable}": ${error.message}`);
        stderrLines.push(error.message);
        finish(null);
      });

      child.on("close", (code) => {
        for (const line of buffers.flush()) {
          handle(line);
        }
        finish(code);
      });
    });

    return result;
  }

  dispose(): void {
    this.cancel();
    this.cancellation?.dispose();
    this.cancellation = undefined;
  }
}

function kill(child: AgentProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else if (child.pid !== undefined) {
      process.kill(-child.pid, "SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null) {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
      }, 3000).unref();
    }
  } catch {
    /* already gone */
  }
}
