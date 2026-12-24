/**
 * Transcript model. Pure data + reducers so streaming updates stay testable
 * without a VS Code dependency.
 */

import { inferToolKind } from "../acp/toolKind.ts";

export interface ContextChip {
  id: string;
  kind: "selection" | "file" | "diagnostics" | "image";
  label: string;
  detail?: string;
  /** Absolute path, when the chip points at a workspace file. */
  path?: string;
  range?: { start: number; end: number };
  language?: string;
  text?: string;
  mimeType?: string;
}

export type ChatItem =
  | UserItem
  | AssistantItem
  | ThinkingItem
  | ToolItem
  | PlanItem
  | PlanLinkItem
  | NoticeItem
  | PermissionItem
  | ModeSwitchItem
  | QuestionItem
  | PlanApprovalItem
  | ElicitationItem;

/** Attachments shown on the user bubble (subset of {@link ContextChip}). */
export type UserMessageAttachment = Pick<
  ContextChip,
  "kind" | "label" | "detail" | "path" | "range" | "mimeType" | "text"
>;

export function userMessageAttachments(chips: ContextChip[]): UserMessageAttachment[] {
  return chips.map((chip) => ({
    kind: chip.kind,
    label: chip.label,
    ...(chip.detail ? { detail: chip.detail } : {}),
    ...(chip.path ? { path: chip.path } : {}),
    ...(chip.range ? { range: chip.range } : {}),
    ...(chip.mimeType ? { mimeType: chip.mimeType } : {}),
    ...(chip.text ? { text: chip.text } : {}),
  }));
}

/** Composer order of typed text and inline `@` file chips, preserved on the user bubble. */
export type UserMessagePart =
  | { type: "text"; text: string }
  | { type: "mention"; mention: UserMessageAttachment };

const USER_MESSAGE_PART_LIMIT = 200;
const USER_MESSAGE_TEXT_LIMIT = 100_000;
const CONTEXT_KINDS = new Set<ContextChip["kind"]>(["selection", "file", "diagnostics", "image"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeUserMessageAttachment(raw: unknown): UserMessageAttachment | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  if (label.length === 0) {
    return undefined;
  }
  const kind = CONTEXT_KINDS.has(raw.kind as ContextChip["kind"])
    ? (raw.kind as ContextChip["kind"])
    : "file";
  const range =
    isRecord(raw.range) && typeof raw.range.start === "number" && typeof raw.range.end === "number"
      ? { start: raw.range.start, end: raw.range.end }
      : undefined;
  return {
    kind,
    label,
    ...(typeof raw.detail === "string" && raw.detail.length > 0 ? { detail: raw.detail } : {}),
    ...(typeof raw.path === "string" && raw.path.length > 0 ? { path: raw.path } : {}),
    ...(range ? { range } : {}),
    ...(typeof raw.mimeType === "string" && raw.mimeType.length > 0 ? { mimeType: raw.mimeType } : {}),
    ...(typeof raw.text === "string" && raw.text.length > 0 ? { text: raw.text } : {}),
  };
}

/**
 * Keep only well-formed composer parts that still contain at least one inline mention.
 * Returns undefined when the bubble should fall back to plain text plus top chips.
 */
// AI-assisted: preserve inline @ file chip order on the sent user message
export function sanitizeUserMessageParts(raw: unknown): UserMessagePart[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const parts: UserMessagePart[] = [];
  for (const entry of raw.slice(0, USER_MESSAGE_PART_LIMIT)) {
    if (!isRecord(entry)) {
      continue;
    }
    if (entry.type === "text" && typeof entry.text === "string") {
      const text = entry.text.replaceAll("\u200b", "").slice(0, USER_MESSAGE_TEXT_LIMIT);
      if (text.length === 0) {
        continue;
      }
      const last = parts[parts.length - 1];
      if (last?.type === "text") {
        last.text = `${last.text}${text}`.slice(0, USER_MESSAGE_TEXT_LIMIT);
      } else {
        parts.push({ type: "text", text });
      }
      continue;
    }
    if (entry.type === "mention") {
      const mention = sanitizeUserMessageAttachment(entry.mention);
      if (mention) {
        parts.push({ type: "mention", mention });
      }
    }
  }
  return parts.some((part) => part.type === "mention") ? parts : undefined;
}

export interface UserItem {
  kind: "user";
  id: string;
  text: string;
  contexts: UserMessageAttachment[];
  /** Inline composer layout. When set, `@` file chips stay in this order instead of the bubble top. */
  parts?: UserMessagePart[];
  at: number;
}

export interface AssistantItem {
  kind: "assistant";
  id: string;
  text: string;
  streaming: boolean;
  at: number;
}

export interface ThinkingItem {
  kind: "thinking";
  id: string;
  text: string;
  streaming: boolean;
  at: number;
  /** Wall-clock end of the thought stream (for “Thought for Ns”). */
  endedAt?: number;
}

export interface ToolDiff {
  path: string;
  oldText?: string;
  newText: string;
}

export interface ToolItem {
  kind: "tool";
  id: string;
  toolCallId: string;
  title: string;
  name?: string;
  toolKind: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  input?: string;
  output?: string;
  diffs: ToolDiff[];
  locations: { path: string; line?: number }[];
  at: number;
  completedAt?: number;
  /** ACP shell session created for `execute` tools (`content.type === "terminal"`). */
  terminalId?: string;
  /** Fetch URL parsed from tool input (flat card). */
  fetchUrl?: string;
}

export interface PlanItem {
  kind: "plan";
  id: string;
  entries: { content: string; priority: string; status: string }[];
  /** Bound `.plan.md` for opening in the plan editor (optional on older snapshots). */
  planUri?: string;
  at: number;
}

export interface PlanLinkItem {
  kind: "plan_link";
  id: string;
  planUri: string;
  title: string;
  at: number;
}

export interface ModeSwitchItem {
  kind: "mode_switch";
  id: string;
  targetModeId: string;
  targetModeLabel: string;
  explanation?: string;
  options: { optionId: string; name: string; kind: string }[];
  resolved?: { optionId: string; label: string; timedOut?: boolean };
  expiresAt: number;
  at: number;
}

export interface NoticeItem {
  kind: "notice";
  id: string;
  level: "info" | "warn" | "error";
  text: string;
  at: number;
}

export interface PermissionItem {
  kind: "permission";
  id: string;
  title: string;
  toolKind?: string;
  detail?: string;
  options: { optionId: string; name: string; kind: string }[];
  resolved?: { optionId: string; label: string };
  at: number;
}

export interface QuestionItem {
  kind: "question";
  id: string;
  title: string;
  questions: {
    id: string;
    prompt: string;
    allowMultiple: boolean;
    options: { id: string; label: string }[];
  }[];
  resolved?: { label: string };
  at: number;
}

export interface PlanApprovalItem {
  kind: "plan_approval";
  id: string;
  title: string;
  overview?: string;
  plan: string;
  todos: { id: string; content: string; status: string }[];
  planUri?: string;
  resolved?: { label: string };
  at: number;
}

export interface ElicitationItem {
  kind: "elicitation";
  id: string;
  message: string;
  mode: "form" | "url";
  url?: string;
  fields: {
    name: string;
    title: string;
    type: "string" | "number" | "integer" | "boolean";
    required: boolean;
    enumValues?: string[];
  }[];
  resolved?: { label: string };
  at: number;
}

let counter = 0;

export function nextItemId(prefix = "item"): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}

export function isToolItemRunning(status: ToolItem["status"]): boolean {
  return status === "pending" || status === "in_progress";
}

/** Cached UI history must not restore tools still marked running (no live updates will arrive). */
export function finalizeInterruptedToolItems(items: ChatItem[]): ChatItem[] {
  return items.map((item) => {
    if (item.kind !== "tool" || !isToolItemRunning(item.status)) {
      return item;
    }
    return {
      ...item,
      status: "failed",
      output: item.output ?? "Interrupted before the tool finished.",
      completedAt: Date.now(),
    };
  });
}

function truncate(value: string, max = 20_000): string {
  return value.length <= max ? value : `${value.slice(0, max)}\n… (${value.length - max} more characters)`;
}

export function stringifyInput(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string") {
    return truncate(value);
  }
  try {
    return truncate(JSON.stringify(value, null, 2));
  } catch {
    return undefined;
  }
}

function isByteArray(value: unknown[]): value is number[] {
  return value.length > 0 && value.every((entry) => typeof entry === "number" && Number.isInteger(entry) && entry >= 0 && entry <= 255);
}

function decodeByteArray(bytes: number[]): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(Uint8Array.from(bytes));
  } catch {
    return bytes.map((byte) => String.fromCharCode(byte)).join("");
  }
}

function appendStderr(text: string, record: Record<string, unknown>): string {
  const stderr = typeof record.stderr === "string" && record.stderr.length > 0 ? record.stderr : "";
  return stderr ? `${text}\n${stderr}` : text;
}

/** Turn a tool's raw output into displayable text (stdout, file content, …). */
export function formatToolOutput(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string") {
    return truncate(value);
  }
  if (Array.isArray(value)) {
    if (isByteArray(value)) {
      return truncate(decodeByteArray(value));
    }
    const parts = value
      .map((entry) => (typeof entry === "string" ? entry : formatToolOutput(entry)))
      .filter((entry): entry is string => Boolean(entry));
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["content", "stdout", "text", "output", "message"]) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.length > 0) {
        return truncate(appendStderr(candidate, record));
      }
      if (Array.isArray(candidate) && isByteArray(candidate)) {
        return truncate(appendStderr(decodeByteArray(candidate), record));
      }
    }
    return stringifyInput(value);
  }
  return String(value);
}

/**
 * Apply a `tool_call_update` onto an existing tool item, keeping fields that
 * the update omits (ACP only sends changed fields).
 */
export function applyToolPatch(
  item: ToolItem,
  update: {
    title?: string | null;
    name?: string | null;
    kind?: string | null;
    status?: string | null;
    rawInput?: unknown;
    rawOutput?: unknown;
    content?: unknown[] | null;
    locations?: { path: string; line?: number | null }[] | null;
  },
): ToolItem {
  const next: ToolItem = { ...item };
  if (update.title) {
    next.title = update.title;
  }
  if (update.name) {
    next.name = update.name;
  }
  if (update.kind) {
    next.toolKind = update.kind;
  }
  next.toolKind = inferToolKind({
    kind: next.toolKind,
    title: next.title,
    name: next.name,
    rawInput: update.rawInput ?? next.input,
  });
  if (update.status) {
    next.status = update.status as ToolItem["status"];
    if (
      next.toolKind === "think" &&
      (update.status === "completed" || update.status === "failed") &&
      next.completedAt === undefined
    ) {
      next.completedAt = Date.now();
    }
  }
  if (update.rawInput !== undefined) {
    next.input = stringifyInput(update.rawInput);
  }
  if (update.rawOutput !== undefined) {
    next.output = formatToolOutput(update.rawOutput);
  }
  if (update.content && update.content.length > 0) {
    const diffs: ToolDiff[] = [];
    const texts: string[] = [];
    for (const entry of update.content) {
      const block = entry as {
        type?: string;
        terminalId?: string;
        content?: { type?: string; text?: string };
        path?: string;
        oldText?: string;
        newText?: string;
      };
      if (block.type === "diff" && typeof block.path === "string" && typeof block.newText === "string") {
        diffs.push({ path: block.path, oldText: block.oldText ?? undefined, newText: block.newText });
      } else if (block.type === "content" && block.content?.type === "text" && block.content.text) {
        texts.push(block.content.text);
      } else if (block.type === "terminal" && typeof block.terminalId === "string") {
        next.terminalId = block.terminalId;
      }
    }
    if (diffs.length > 0) {
      next.diffs = diffs;
    }
    if (texts.length > 0) {
      next.output = truncate(texts.join("\n"));
    }
  }
  if (update.locations) {
    next.locations = update.locations.map((location) => ({
      path: location.path,
      ...(location.line ? { line: location.line } : {}),
    }));
  }
  if (next.toolKind === "read" || next.toolKind === "delete" || next.toolKind === "move") {
    next.output = undefined;
  }
  if (next.toolKind === "fetch") {
    next.output = undefined;
    const fetchUrl = fetchUrlFromToolInput(next.input);
    if (fetchUrl) {
      next.fetchUrl = fetchUrl;
    }
  }
  if (next.toolKind === "search" && next.locations.length > 0) {
    next.output = undefined;
  }
  return next;
}

function fetchUrlFromToolInput(input?: string): string | undefined {
  if (!input) {
    return undefined;
  }
  try {
    const value = JSON.parse(input) as Record<string, unknown>;
    for (const key of ["url", "uri", "href"]) {
      const candidate = value[key];
      if (typeof candidate === "string" && candidate.length > 0) {
        return candidate;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}
