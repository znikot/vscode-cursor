/**
 * Tolerant parser for `cursor-agent --print --output-format stream-json`.
 * The CLI emits one JSON object per line; unknown shapes degrade to `raw`
 * events so a CLI upgrade never breaks the extension outright.
 */

export type StreamEvent =
  | { kind: "init"; sessionId?: string; model?: string; cwd?: string }
  | { kind: "thinking"; text: string }
  | { kind: "thinkingDone" }
  | { kind: "message"; role: string; text: string }
  | { kind: "tool"; name: string; status: "started" | "completed"; detail?: string }
  | { kind: "result"; ok: boolean; text?: string; durationMs?: number; error?: string; sessionId?: string }
  | { kind: "raw"; line: string };

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function textFromContent(content: unknown): string | undefined {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts: string[] = [];
  for (const item of content) {
    const block = asRecord(item);
    if (!block) {
      continue;
    }
    const text = asString(block.text);
    if (text) {
      parts.push(text);
    }
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

/** Best-effort tool name from shapes like `{ readToolCall: {...} }`. */
function toolName(call: unknown): string {
  const record = asRecord(call);
  if (!record) {
    return "tool";
  }
  const explicit = asString(record.name) ?? asString(record.toolName) ?? asString(record.tool);
  if (explicit) {
    return explicit;
  }
  for (const key of Object.keys(record)) {
    if (key.endsWith("ToolCall") || key.endsWith("_call")) {
      return key.replace(/ToolCall$/, "").replace(/_call$/, "");
    }
  }
  const first = Object.keys(record)[0];
  return first ?? "tool";
}

function toolDetail(call: unknown): string | undefined {
  const record = asRecord(call);
  if (!record) {
    return undefined;
  }
  const body = asRecord(record.tool_call) ?? record;
  const firstValue = Object.values(body).find((v) => asRecord(v));
  const callBody = asRecord(firstValue);
  const args = asRecord(callBody?.args) ?? asRecord(callBody?.params);
  if (!args) {
    return undefined;
  }
  // Prefer a path-like argument: it is the most useful one-liner in a log.
  for (const key of ["path", "file_path", "filePath", "target_file", "command", "query", "pattern"]) {
    const value = asString(args[key]);
    if (value) {
      return value.length > 120 ? `${value.slice(0, 117)}…` : value;
    }
  }
  return undefined;
}

/** Parse one NDJSON line. Returns `undefined` for blank lines. */
export function parseStreamLine(line: string): StreamEvent | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  let payload: Json | undefined;
  try {
    payload = asRecord(JSON.parse(trimmed));
  } catch {
    payload = undefined;
  }
  if (!payload) {
    return { kind: "raw", line: trimmed };
  }

  const type = asString(payload.type) ?? "";
  const subtype = asString(payload.subtype) ?? "";
  const sessionId = asString(payload.session_id) ?? asString(payload.sessionId);

  switch (type) {
    case "system":
      if (subtype === "init" || subtype === "") {
        return {
          kind: "init",
          sessionId,
          model: asString(payload.model),
          cwd: asString(payload.cwd),
        };
      }
      return { kind: "raw", line: trimmed };
    case "thinking": {
      if (subtype === "completed") {
        return { kind: "thinkingDone" };
      }
      return { kind: "thinking", text: asString(payload.text) ?? "" };
    }
    case "assistant":
    case "user": {
      const message = asRecord(payload.message);
      const text = textFromContent(message?.content) ?? asString(payload.result) ?? "";
      return { kind: "message", role: type, text };
    }
    case "tool_call":
    case "tool": {
      return {
        kind: "tool",
        name: toolName(payload.tool_call ?? payload.toolCall ?? payload.call ?? payload),
        status: subtype === "completed" ? "completed" : "started",
        detail: toolDetail(payload.tool_call ?? payload.toolCall ?? payload),
      };
    }
    case "result": {
      const isError = payload.is_error === true || subtype === "error";
      return {
        kind: "result",
        ok: !isError,
        text: asString(payload.result),
        durationMs: typeof payload.duration_ms === "number" ? payload.duration_ms : undefined,
        error: asString(payload.error) ?? (isError ? asString(payload.result) : undefined),
        sessionId,
      };
    }
    default:
      return { kind: "raw", line: trimmed };
  }
}

/**
 * Incremental NDJSON splitter: feed raw stdout chunks, get complete lines.
 */
export class LineBuffer {
  private buffer = "";

  push(chunk: string): string[] {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? "";
    return lines;
  }

  flush(): string[] {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest.length > 0 ? [rest] : [];
  }
}
