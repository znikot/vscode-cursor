import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isRecognizedPlanUri } from "./planFileFormat.ts";

/** True for the agent's Create Plan tool, whose result names the saved plan file. */
// AI-assisted: recognize Create Plan calls so their saved plan file can be linked
export function isCreatePlanTool(input: {
  title?: string | null;
  name?: string | null;
  kind?: string | null;
  toolKind?: string | null;
  rawInput?: unknown;
}): boolean {
  const kind = String(input.kind ?? input.toolKind ?? "").toLowerCase();
  if (kind === "read" || kind === "search" || kind === "fetch") {
    return false;
  }
  const labels = [input.title, input.name].filter((value): value is string => typeof value === "string");
  if (labels.some((label) => /^\s*create[\s_-]*plan(?:\s*:|\s*$)/i.test(label) || /^createplan$/i.test(label.trim()))) {
    return true;
  }
  const raw = input.rawInput;
  if (raw && typeof raw === "object") {
    const toolName = (raw as { _toolName?: unknown; toolName?: unknown })._toolName ?? (raw as { toolName?: unknown }).toolName;
    if (typeof toolName === "string" && /^create[\s_-]*plan$/i.test(toolName.trim())) {
      return true;
    }
  }
  if (typeof raw === "string" && /"(_toolName|toolName)"\s*:\s*"createPlan"/i.test(raw)) {
    return true;
  }
  return false;
}

/** Plan name from `Create Plan: <name>` or from the tool input's `name`. */
// AI-assisted: read the Create Plan name to match its saved file
export function createPlanName(input: {
  title?: string | null;
  rawInput?: unknown;
}): string | undefined {
  if (typeof input.title === "string") {
    const fromTitle = /^\s*create[\s_-]*plan\s*:\s*(.+?)\s*$/i.exec(input.title);
    if (fromTitle?.[1]) {
      return fromTitle[1];
    }
  }
  let raw = input.rawInput;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = undefined;
    }
  }
  if (raw && typeof raw === "object") {
    const name = (raw as { name?: unknown }).name;
    if (typeof name === "string" && name.trim()) {
      return name.trim();
    }
  }
  return undefined;
}

function uriToPath(value: string): string | undefined {
  try {
    if (/^file:/i.test(value)) {
      return fileURLToPath(value);
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      return decodeURIComponent(new URL(value).pathname);
    }
  } catch {
    return undefined;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Read the plan file reported by Create Plan, for example
 * `Plan saved to file:///Users/me/.cursor/plans/Mail%20channel%20design-a173d17a.plan.md`.
 */
// AI-assisted: extract the saved plan path from Create Plan output
export function planPathFromCreatePlanOutput(output: unknown): string | undefined {
  const text =
    typeof output === "string"
      ? output
      : output && typeof output === "object"
        ? JSON.stringify(output)
        : undefined;
  if (!text) {
    return undefined;
  }
  const saved = /Plan saved to\s+(.+?(?:\.plan\.md|plan\.md))/i.exec(text);
  const candidate =
    saved?.[1]?.trim() ??
    /(?:file|vscode-remote):\/\/\S*?(?:\.plan\.md|\/plan\.md)/i.exec(text)?.[0];
  if (!candidate) {
    return undefined;
  }
  const fsPath = uriToPath(candidate.replace(/^[<"'`]+|[>"'`]+$/g, ""));
  if (!fsPath || !isRecognizedPlanUri(fsPath)) {
    return undefined;
  }
  return fsPath;
}

/** Cursor names saved plans `<title>-<first 8 chars of session id>.plan.md`. */
export function planFileBelongsToSession(fileName: string, sessionId: string): boolean {
  const prefix = sessionId.trim().slice(0, 8).toLowerCase();
  if (prefix.length < 8) {
    return false;
  }
  return path.basename(fileName).toLowerCase().endsWith(`-${prefix}.plan.md`);
}

function fileNameMatchesPlanName(fileName: string, planName: string, sessionId: string): boolean {
  const prefix = sessionId.trim().slice(0, 8);
  const base = path.basename(fileName);
  const expected = `${planName.trim()}-${prefix}.plan.md`;
  return base.toLowerCase() === expected.toLowerCase();
}

/**
 * Pick the saved plan file for a session when Create Plan did not report its path.
 * Files from one session share the session id suffix, so the plan name decides between them.
 */
// AI-assisted: choose the session's plan file by session suffix and plan name
export function choosePlanFileForSession(
  files: readonly { path: string; mtimeMs: number }[],
  sessionId: string,
  planName?: string,
): string | undefined {
  const matches = files.filter((file) => planFileBelongsToSession(file.path, sessionId));
  if (matches.length === 0) {
    return undefined;
  }
  if (planName?.trim()) {
    const named = matches.filter((file) => fileNameMatchesPlanName(file.path, planName, sessionId));
    return [...named].sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.path;
  }
  return [...matches].sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.path;
}
