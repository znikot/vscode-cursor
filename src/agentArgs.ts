/**
 * Pure helpers that turn extension settings into `cursor-agent` arguments.
 * No `vscode` imports here so the module stays unit-testable.
 */

export type AgentMode = "agent" | "plan" | "ask";
export type SandboxMode = "auto" | "enabled" | "disabled";

export interface AgentLaunchOptions {
  /** Extra raw arguments, appended before the positional prompt. */
  args?: readonly string[];
  mode?: AgentMode;
  model?: string;
  force?: boolean;
  autoReview?: boolean;
  sandbox?: SandboxMode;
  trust?: boolean;
  approveMcps?: boolean;
  /** Working directory passed to `--workspace` (only needed when it differs from the terminal cwd). */
  workspace?: string;
  addDirs?: readonly string[];
  /** `true` opens the CLI's session picker, a string resumes that chat id. */
  resume?: true | string;
  /** Continue the most recent session. */
  continueSession?: boolean;
  /** Positional prompt; kept last because the CLI parses it positionally. */
  prompt?: string;
}

/** Interactive launch arguments (no `--print`). */
export function buildAgentArgs(options: AgentLaunchOptions = {}): string[] {
  const out: string[] = [];

  if (options.mode === "plan") {
    out.push("--plan");
  } else if (options.mode === "ask") {
    out.push("--mode", "ask");
  }

  if (options.model) {
    out.push("--model", options.model);
  }
  if (options.force) {
    out.push("--force");
  }
  if (options.autoReview) {
    out.push("--auto-review");
  }
  if (options.sandbox && options.sandbox !== "auto") {
    out.push("--sandbox", options.sandbox);
  }
  if (options.approveMcps) {
    out.push("--approve-mcps");
  }
  if (options.trust) {
    out.push("--trust");
  }
  if (options.workspace) {
    out.push("--workspace", options.workspace);
  }
  for (const dir of options.addDirs ?? []) {
    out.push("--add-dir", dir);
  }
  if (options.continueSession) {
    out.push("--continue");
  }
  if (options.resume === true) {
    out.push("--resume");
  } else if (typeof options.resume === "string" && options.resume.length > 0) {
    out.push("--resume", options.resume);
  }

  out.push(...(options.args ?? []));

  const prompt = options.prompt?.trim();
  if (prompt) {
    out.push(prompt);
  }
  return out;
}

/** Quote an argument for display in a shell-ish command line. */
export function quoteArg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : JSON.stringify(arg);
}

/** Render a human readable command line for logs and notifications. */
export function formatCommandLine(executable: string, args: readonly string[]): string {
  return [executable, ...args].map(quoteArg).join(" ");
}

/** Version string extracted from `cursor-agent --version` output, if any. */
export function parseVersion(output: string): string | undefined {
  const match = output.match(/\b(\d{4}\.\d{1,2}\.\d{1,2}(?:[-+][\w.]+)?)\b/);
  if (match?.[1]) {
    return match[1];
  }
  const semver = output.match(/\b(\d+\.\d+\.\d+(?:[-+][\w.]+)?)\b/);
  return semver?.[1];
}
