import * as vscode from "vscode";
import type { AgentLaunchOptions, AgentMode, OutputFormat, SandboxMode } from "./agentArgs.ts";

export const SETTINGS_SECTION = "cursorAgent";

export interface ResolvedConfig {
  executable: string;
  extraArgs: string[];
  mode: AgentMode;
  model: string;
  force: boolean;
  autoReview: boolean;
  sandbox: SandboxMode;
  trust: boolean;
  approveMcps: boolean;
  terminalLocation: "editorSide" | "editorTab" | "panel";
  autoSubmitSelection: boolean;
  bracketedPaste: boolean;
  env: Record<string, string>;
  headlessOutputFormat: OutputFormat;
}

function readConfig(): ResolvedConfig {
  const config = vscode.workspace.getConfiguration(SETTINGS_SECTION);
  const env = config.get<Record<string, unknown>>("env", {});
  return {
    executable: (config.get<string>("executable", "cursor-agent") || "cursor-agent").trim(),
    extraArgs: config.get<string[]>("extraArgs", []).filter((arg) => arg.length > 0),
    mode: config.get<AgentMode>("defaultMode", "agent"),
    model: config.get<string>("model", "").trim(),
    force: config.get<boolean>("force", false),
    autoReview: config.get<boolean>("autoReview", false),
    sandbox: config.get<SandboxMode>("sandbox", "auto"),
    trust: config.get<boolean>("trustWorkspace", false),
    approveMcps: config.get<boolean>("approveMcps", false),
    terminalLocation: config.get<ResolvedConfig["terminalLocation"]>("terminalLocation", "editorSide"),
    autoSubmitSelection: config.get<boolean>("autoSubmitSelection", true),
    bracketedPaste: config.get<boolean>("bracketedPaste", true),
    env: Object.fromEntries(
      Object.entries(env)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([key, value]) => [key, value]),
    ),
    headlessOutputFormat: config.get<OutputFormat>("headlessOutputFormat", "stream-json"),
  };
}

/** Settings snapshot merged with per-invocation overrides. */
export function resolveLaunchOptions(overrides: Partial<AgentLaunchOptions> = {}): AgentLaunchOptions {
  const config = readConfig();
  return {
    args: config.extraArgs,
    mode: config.mode,
    model: config.model || undefined,
    force: config.force,
    autoReview: config.autoReview,
    sandbox: config.sandbox,
    trust: config.trust,
    approveMcps: config.approveMcps,
    ...overrides,
  };
}

export function getConfig(): ResolvedConfig {
  return readConfig();
}

/** Config section keys that affect agent launches, used for change detection. */
export function onConfigChanged(listener: () => void): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration(SETTINGS_SECTION)) {
      listener();
    }
  });
}

export function outputChannel(name = "Cursor Agent"): vscode.LogOutputChannel {
  return vscode.window.createOutputChannel(name, { log: true });
}
