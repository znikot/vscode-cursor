/**
 * Backend identity for the coding-agent CLI. The file name is not enough:
 * `cursor-agent` may be a Grok Build binary.
 *
 * AI-assisted: classify Grok Build and the legacy Cursor CLI from version text.
 * AI-assisted since: 2026-12-24
 */

export type AgentBackend = "grok" | "cursor";

export const DEFAULT_EXECUTABLE = "cursor-agent";
export const DEFAULT_ACP_ARGS = ["acp"] as const;

const CURSOR_VERSION_RE = /\b\d{4}\.\d{1,2}\.\d{1,2}-[0-9a-f]+\b/i;
const GROK_VERSION_RE = /\bgrok\s+\d+\.\d+/i;

export function isDefaultExecutable(executable: string): boolean {
  return executable.trim() === DEFAULT_EXECUTABLE;
}

export function isDefaultAcpArgs(args: readonly string[]): boolean {
  return args.length === 1 && args[0] === "acp";
}

/** Classify a `--version` line. Unknown text falls back to the executable name. */
export function classifyBackend(versionOutput: string, executable: string): AgentBackend {
  const text = versionOutput.trim();
  if (GROK_VERSION_RE.test(text) || /^grok\b/i.test(text)) {
    return "grok";
  }
  if (CURSOR_VERSION_RE.test(text)) {
    return "cursor";
  }
  const base = executable.replace(/\\/g, "/").split("/").pop() ?? executable;
  if (/^grok(\.exe)?$/i.test(base)) {
    return "grok";
  }
  return "cursor";
}

export function acpArgsForBackend(backend: AgentBackend, configured: readonly string[]): string[] {
  if (!isDefaultAcpArgs(configured)) {
    return [...configured];
  }
  return backend === "grok" ? ["agent", "stdio"] : ["acp"];
}

/** Grok rejects `--trust` after `agent stdio`; the legacy CLI accepts it after `acp`. */
export function withTrustArgs(backend: AgentBackend, args: readonly string[], trust: boolean): string[] {
  if (!trust) {
    return [...args];
  }
  if (backend === "grok") {
    return args[0] === "--trust" ? [...args] : ["--trust", ...args];
  }
  return args.includes("--trust") ? [...args] : [...args, "--trust"];
}

export function loginCommand(backend: AgentBackend): string {
  return backend === "grok" ? "grok login" : "cursor-agent login";
}

export function backendLabel(backend: AgentBackend): string {
  return backend === "grok" ? "Grok Build" : "cursor-agent";
}

export function trustHint(backend: AgentBackend): string {
  if (backend === "grok") {
    return 'Grok Build is waiting for workspace trust. Open a terminal and run `grok` once to trust this folder, or enable "cursorAgent.trustWorkspace" and retry.';
  }
  return 'cursor-agent is waiting for workspace trust. Open a terminal and run `cursor-agent` once to trust this folder, or enable "cursorAgent.trustWorkspace" and retry.';
}

export function missingCliHint(backend: AgentBackend, executable: string): string {
  const name = backendLabel(backend);
  return `${name} was not found ("${executable}"). Install the CLI or set "cursorAgent.executable".`;
}

/**
 * Map the extension setting (`agent` / `plan` / `ask`) onto a mode id the
 * current session advertised. Grok's agent mode id is `default`.
 */
export function resolveAdvertisedModeId(
  requested: string,
  modes: readonly { id: string }[],
): string | undefined {
  const ids = modes.map((mode) => mode.id);
  if (ids.includes(requested)) {
    return requested;
  }
  if (requested === "agent" && ids.includes("default")) {
    return "default";
  }
  if (requested === "default" && ids.includes("agent")) {
    return "agent";
  }
  return undefined;
}

export function displayModeName(mode: { id: string; name: string }): string {
  if (mode.id === "default" && (!mode.name || /^default$/i.test(mode.name))) {
    return "Agent";
  }
  return mode.name || mode.id;
}

export interface SlashCommandInfo {
  name: string;
  description: string;
}

export function parseAvailableCommands(raw: unknown): SlashCommandInfo[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const commands: SlashCommandInfo[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const record = entry as { name?: unknown; description?: unknown };
    if (typeof record.name !== "string" || record.name.trim().length === 0) {
      continue;
    }
    commands.push({
      name: record.name.replace(/^\//, ""),
      description: typeof record.description === "string" ? record.description : "",
    });
  }
  return commands;
}

export function commandsFromInitialize(init: { _meta?: unknown } | undefined): SlashCommandInfo[] {
  const meta = init?._meta;
  if (!meta || typeof meta !== "object") {
    return [];
  }
  return parseAvailableCommands((meta as { availableCommands?: unknown }).availableCommands);
}
