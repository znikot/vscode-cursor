/**
 * Infer a tool kind when the agent omits it or uses a Grok tool name.
 *
 * AI-assisted: recognize Grok tool titles so existing cards can classify them.
 * AI-assisted since: 2026-12-24
 */

const KNOWN = new Set(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"]);

export function inferToolKind(input: {
  kind?: string | null;
  title?: string | null;
  name?: string | null;
  rawInput?: unknown;
}): string {
  const kind = (input.kind ?? "").trim().toLowerCase();
  if (kind && kind !== "other" && KNOWN.has(kind)) {
    return kind;
  }
  const label = `${input.name ?? ""} ${input.title ?? ""}`.toLowerCase();
  let raw: Record<string, unknown> | undefined;
  if (input.rawInput && typeof input.rawInput === "object") {
    raw = input.rawInput as Record<string, unknown>;
  } else if (typeof input.rawInput === "string") {
    try {
      const parsed = JSON.parse(input.rawInput) as unknown;
      if (parsed && typeof parsed === "object") {
        raw = parsed as Record<string, unknown>;
      }
    } catch {
      raw = undefined;
    }
  }
  const toolName = typeof raw?._toolName === "string" ? raw._toolName : typeof raw?.toolName === "string" ? raw.toolName : "";
  const haystack = `${label} ${toolName}`.toLowerCase();

  if (/run_terminal_command|execute\s+`|\bbash\b|\bshell\b|terminal/.test(haystack) || typeof raw?.command === "string" || typeof raw?.cmd === "string") {
    return "execute";
  }
  if (/\b(grep|glob|search|rg)\b/.test(haystack) || typeof raw?.pattern === "string") {
    return "search";
  }
  if (/\b(fetch|web fetch|http)/.test(haystack) || typeof raw?.url === "string") {
    return "fetch";
  }
  if (/\b(delete|remove)\b/.test(haystack)) {
    return "delete";
  }
  if (/\b(move|rename)\b/.test(haystack)) {
    return "move";
  }
  if (/\b(edit|write|strreplace|apply_patch|search_replace)\b/.test(haystack) || typeof raw?.file_path === "string") {
    return "edit";
  }
  if (/\b(read_file|read|cat|open file)\b/.test(haystack) || typeof raw?.path === "string" || typeof raw?.target_file === "string") {
    return "read";
  }
  if (/\bthink/.test(haystack)) {
    return "think";
  }
  if (/switch.?mode/.test(haystack)) {
    return "switch_mode";
  }
  return kind || "other";
}
