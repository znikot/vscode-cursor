import type * as vscode from "vscode";
import type { PlanEntry } from "../acp/protocol.ts";
import {
  type PlanDocument,
  type PlanTodo,
  type PlanTodoStatus,
  normalizeTodoStatus,
  parsePlanFile,
  serializePlanFile,
} from "./planFileFormat.ts";

export interface AcpTodoSnapshot {
  id?: string;
  content: string;
  status: PlanTodoStatus;
  priority?: PlanTodo["priority"];
}

export function normalizeAcpTodoStatus(raw: string | undefined): PlanTodoStatus {
  if (!raw) {
    return "pending";
  }
  const upper = raw.trim().toUpperCase();
  if (upper.includes("IN_PROGRESS") || upper === "IN_PROGRESS") {
    return "in_progress";
  }
  if (upper.includes("COMPLETED") || upper === "COMPLETED") {
    return "completed";
  }
  if (upper.includes("CANCELLED") || upper === "CANCELLED") {
    return "cancelled";
  }
  if (upper.includes("PENDING") || upper === "PENDING") {
    return "pending";
  }
  return normalizeTodoStatus(raw.replace(/^TODO_STATUS_/iu, "").toLowerCase());
}

export function snapshotsFromPlanEntries(entries: PlanEntry[]): AcpTodoSnapshot[] {
  return entries.map((entry) => ({
    content: entry.content,
    status: normalizeAcpTodoStatus(entry.status),
    priority: entry.priority,
  }));
}

function todoFromSnapshot(snapshot: AcpTodoSnapshot, index: number): PlanTodo {
  return {
    id: snapshot.id ?? `todo-${index + 1}`,
    content: snapshot.content,
    status: snapshot.status,
    ...(snapshot.priority ? { priority: snapshot.priority } : {}),
  };
}

export function mergeTodoSnapshotsIntoDocument(
  doc: PlanDocument,
  incoming: AcpTodoSnapshot[],
  merge: boolean,
): PlanDocument {
  if (incoming.length === 0) {
    return doc;
  }
  if (!merge) {
    return {
      ...doc,
      todos: incoming.map((snapshot, index) => todoFromSnapshot(snapshot, index)),
    };
  }

  const existing = [...doc.todos];
  const byId = new Map(existing.map((todo) => [todo.id, todo]));
  const byContent = new Map(existing.map((todo) => [todo.content.trim(), todo]));

  for (const snapshot of incoming) {
    const patch: Partial<PlanTodo> = {
      content: snapshot.content,
      status: snapshot.status,
      ...(snapshot.priority ? { priority: snapshot.priority } : {}),
    };
    let target: PlanTodo | undefined;
    if (snapshot.id) {
      target = byId.get(snapshot.id);
    }
    if (!target && snapshot.content) {
      target = byContent.get(snapshot.content.trim());
    }
    if (target) {
      Object.assign(target, patch);
      if (snapshot.id && target.id !== snapshot.id) {
        target.id = snapshot.id;
      }
      continue;
    }
    const created: PlanTodo = {
      id: snapshot.id ?? `todo-sync-${existing.length + 1}`,
      content: snapshot.content,
      status: snapshot.status,
      ...(snapshot.priority ? { priority: snapshot.priority } : {}),
    };
    existing.push(created);
    byId.set(created.id, created);
    if (created.content) {
      byContent.set(created.content.trim(), created);
    }
  }

  return { ...doc, todos: existing };
}

// AI-assisted: accept Update TODOs input stored or delivered as a JSON string
export function parseTodosFromToolInput(rawInput: unknown): { todos: AcpTodoSnapshot[]; merge: boolean } | undefined {
  if (typeof rawInput === "string") {
    try {
      rawInput = JSON.parse(rawInput);
    } catch {
      return undefined;
    }
  }
  if (!rawInput || typeof rawInput !== "object") {
    return undefined;
  }
  const record = rawInput as Record<string, unknown>;
  const toolName = String(record._toolName ?? record.toolName ?? record.name ?? "");
  if (!/updateTodos|TodoWrite|todo_write/iu.test(toolName)) {
    return undefined;
  }
  const rawTodos = record.todos;
  if (!Array.isArray(rawTodos)) {
    return undefined;
  }
  const todos: AcpTodoSnapshot[] = [];
  for (const entry of rawTodos) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const row = entry as Record<string, unknown>;
    const content = typeof row.content === "string" ? row.content : typeof row.title === "string" ? row.title : "";
    if (!content && !row.id) {
      continue;
    }
    todos.push({
      id: typeof row.id === "string" ? row.id : undefined,
      content,
      status: normalizeAcpTodoStatus(typeof row.status === "string" ? row.status : undefined),
    });
  }
  if (todos.length === 0) {
    return undefined;
  }
  const merge = record.merge !== false;
  return { todos, merge };
}

export function parseCursorUpdateTodosNotification(
  params: unknown,
): { todos: AcpTodoSnapshot[]; merge: boolean } | undefined {
  if (!params || typeof params !== "object") {
    return undefined;
  }
  const record = params as Record<string, unknown>;
  const rawTodos = record.todos;
  if (!Array.isArray(rawTodos)) {
    return undefined;
  }
  const todos: AcpTodoSnapshot[] = [];
  for (const entry of rawTodos) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const row = entry as Record<string, unknown>;
    const content = typeof row.content === "string" ? row.content : "";
    todos.push({
      id: typeof row.id === "string" ? row.id : undefined,
      content,
      status: normalizeAcpTodoStatus(typeof row.status === "string" ? row.status : undefined),
    });
  }
  if (todos.length === 0) {
    return undefined;
  }
  return { todos, merge: record.merge !== false };
}

export async function writePlanDocumentIfChanged(uri: vscode.Uri, doc: PlanDocument): Promise<boolean> {
  const next = serializePlanFile(doc);
  const previous = await vscode.workspace.fs.readFile(uri).catch(() => undefined);
  if (previous && Buffer.from(previous).toString("utf8") === next) {
    return false;
  }
  await vscode.workspace.fs.writeFile(uri, Buffer.from(next, "utf8"));
  return true;
}

export async function applyTodoSnapshotsToPlanFile(
  uri: vscode.Uri,
  snapshots: AcpTodoSnapshot[],
  merge: boolean,
): Promise<PlanDocument | undefined> {
  if (snapshots.length === 0) {
    return undefined;
  }
  let text: string;
  try {
    text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
  } catch {
    return undefined;
  }
  const fallbackName = uri.fsPath.replace(/^.*[/\\]/u, "").replace(/\.plan\.md$/u, "");
  const parsed = parsePlanFile(text, fallbackName);
  const merged = mergeTodoSnapshotsIntoDocument(parsed, snapshots, merge);
  await writePlanDocumentIfChanged(uri, merged);
  return merged;
}