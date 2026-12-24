import { isToolItemRunning, type ToolItem } from "../chat/items.ts";

export const SUMMARY_LOCATION_LIMIT = 10;

export function isToolRunning(status: ToolItem["status"]): boolean {
  return isToolItemRunning(status);
}

export function collapsibleToolOpen(status: ToolItem["status"]): boolean {
  return isToolRunning(status);
}

function parseInput(input?: string): Record<string, unknown> | undefined {
  if (!input) {
    return undefined;
  }
  try {
    const value = JSON.parse(input) as unknown;
    if (typeof value === "object" && value !== null) {
      return value as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const EXECUTE_TITLE_RE = /^Execute [`'](.+)[`']$/s;

export function executeToolCommandLine(item: Pick<ToolItem, "toolKind" | "input" | "title">): string | undefined {
  if (item.toolKind !== "execute") {
    return undefined;
  }
  const parsed = parseInput(item.input);
  const command = pickString(parsed, ["command", "cmd", "script", "shellCommand"]);
  if (command) {
    return command;
  }
  const fromTitle = EXECUTE_TITLE_RE.exec(item.title)?.[1];
  return fromTitle && fromTitle.length > 0 ? fromTitle : undefined;
}

function pickString(record: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!record) {
    return undefined;
  }
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

/** Secondary line in a collapsed tool header (command, URL, match count, …). */
export function toolSummaryHint(item: Pick<ToolItem, "toolKind" | "input" | "locations" | "title">): string | undefined {
  const parsed = parseInput(item.input);
  switch (item.toolKind) {
    case "execute": {
      const command = executeToolCommandLine(item);
      if (!command) {
        return undefined;
      }
      return command.length > 140 ? `${command.slice(0, 137)}…` : command;
    }
    case "fetch": {
      return pickString(parsed, ["url", "uri", "href", "target_file"]);
    }
    case "search": {
      const query = pickString(parsed, ["pattern", "query", "search", "glob"]);
      if (query) {
        return query.length > 100 ? `${query.slice(0, 97)}…` : query;
      }
      if (item.locations.length > 0) {
        const n = item.locations.length;
        return `${n} match${n === 1 ? "" : "es"}`;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** Prefer a concise display string over raw JSON in expanded bodies. */
export function formatToolInputForDisplay(item: Pick<ToolItem, "toolKind" | "input">): string | undefined {
  if (!item.input) {
    return undefined;
  }
  const parsed = parseInput(item.input);
  switch (item.toolKind) {
    case "execute": {
      const command = pickString(parsed, ["command", "cmd", "script", "shellCommand"]);
      if (command) {
        const cwd = pickString(parsed, ["cwd", "workingDirectory", "working_directory"]);
        return cwd ? `$ cd ${cwd}\n$ ${command}` : command;
      }
      break;
    }
    case "fetch": {
      const url = pickString(parsed, ["url", "uri", "href"]);
      if (url) {
        return url;
      }
      break;
    }
    case "search": {
      const parts: string[] = [];
      const pattern = pickString(parsed, ["pattern", "query", "search"]);
      const glob = pickString(parsed, ["glob", "path", "include"]);
      if (pattern) {
        parts.push(`pattern: ${pattern}`);
      }
      if (glob) {
        parts.push(`in: ${glob}`);
      }
      if (parts.length > 0) {
        return parts.join("\n");
      }
      break;
    }
    default:
      break;
  }
  return item.input;
}

export function showLocationsInToolSummary(item: Pick<ToolItem, "toolKind" | "locations">): boolean {
  return item.locations.length > 0 && item.toolKind !== "read" && item.toolKind !== "edit";
}

export function showToolInputSection(item: Pick<ToolItem, "toolKind" | "input" | "locations" | "title">): boolean {
  if (item.toolKind === "execute" && executeToolCommandLine(item)) {
    return false;
  }
  const display = formatToolInputForDisplay(item);
  if (!display) {
    return false;
  }
  const hint = toolSummaryHint(item);
  if (hint && display.trim() === hint.trim()) {
    return false;
  }
  return true;
}

export function showToolOutputSection(item: Pick<ToolItem, "toolKind" | "output" | "locations">): boolean {
  if (!item.output) {
    return false;
  }
  if (item.toolKind === "read" || item.toolKind === "fetch" || item.toolKind === "delete" || item.toolKind === "move") {
    return false;
  }
  if (item.toolKind === "search" && item.locations.length > 0) {
    return false;
  }
  return true;
}

export const FLAT_PATH_TOOL_KINDS = new Set(["read", "delete", "move"]);

export function isFlatPathTool(toolKind: string): boolean {
  return FLAT_PATH_TOOL_KINDS.has(toolKind);
}

export function isFlatFetchTool(toolKind: string): boolean {
  return toolKind === "fetch";
}

export function pathToolFileRefs(item: Pick<ToolItem, "locations" | "input">): { path: string; line?: number }[] {
  if (item.locations.length > 0) {
    return item.locations.map((location) => ({
      path: location.path,
      ...(location.line ? { line: location.line } : {}),
    }));
  }
  const parsed = parseInput(item.input);
  const singlePath = pickString(parsed, ["path", "file", "file_path", "target_file", "from", "to", "source", "destination"]);
  if (singlePath) {
    return [{ path: singlePath }];
  }
  return [];
}

export function fetchUrlFromInput(input?: string): string | undefined {
  return pickString(parseInput(input), ["url", "uri", "href"]);
}

export function flatPathToolLabel(toolKind: string): string {
  switch (toolKind) {
    case "read":
      return "Read";
    case "delete":
      return "Delete";
    case "move":
      return "Move";
    default:
      return toolKind;
  }
}