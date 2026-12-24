export type PlanTodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

export interface PlanTodo {
  id: string;
  content: string;
  status: PlanTodoStatus;
  priority?: "high" | "medium" | "low";
}

export interface PlanDocument {
  name: string;
  overview: string;
  todos: PlanTodo[];
  body: string;
  /** Parsed from frontmatter when present. */
  sessionId?: string;
}

export function normalizeTodoStatus(raw: string | undefined): PlanTodoStatus {
  if (!raw) {
    return "pending";
  }
  const value = raw.trim().replace(/-/g, "_");
  if (value === "in_progress") {
    return "in_progress";
  }
  if (value === "completed") {
    return "completed";
  }
  if (value === "cancelled") {
    return "cancelled";
  }
  return "pending";
}

/** True when Build should be allowed (incomplete work remains). */
export function planHasPendingBuildWork(todos: PlanTodo[]): boolean {
  if (todos.length === 0) {
    return false;
  }
  return todos.some((todo) => todo.status === "pending" || todo.status === "in_progress");
}

export function planDisplayTitle(doc: PlanDocument): string {
  const body = doc.body.trim();
  if (body.length > 0) {
    const firstLine = body.split(/\r?\n/u).find((line) => line.trim().length > 0);
    if (firstLine) {
      const h1 = /^#\s+(.+)$/u.exec(firstLine.trim());
      if (h1?.[1]) {
        return h1[1].trim();
      }
    }
  }
  if (doc.name.length > 0) {
    return doc.name;
  }
  return "Plan";
}

export function sessionIdFromPlanMeta(meta: Record<string, unknown>): string | undefined {
  const direct = meta.sessionId ?? meta.session_id;
  return typeof direct === "string" && direct.length > 0 ? direct : undefined;
}

export function isCursorPlanUri(fsPath: string): boolean {
  const normalized = fsPath.replace(/\\/g, "/");
  return normalized.includes("/.cursor/plans/") && normalized.endsWith(".plan.md");
}

/** Grok Build writes the active plan to `~/.grok/sessions/<cwd>/<session>/plan.md`. */
// AI-assisted: recognize Grok session plan files alongside Cursor plan files
export function isGrokSessionPlanUri(fsPath: string): boolean {
  const normalized = fsPath.replace(/\\/g, "/");
  return /\/\.grok\/sessions\/.+\/plan\.md$/u.test(normalized);
}

export function isRecognizedPlanUri(fsPath: string): boolean {
  return isCursorPlanUri(fsPath) || isGrokSessionPlanUri(fsPath);
}

export function isPlanMarkdownPath(fsPath: string): boolean {
  const normalized = fsPath.replace(/\\/g, "/");
  return normalized.endsWith(".plan.md") || isGrokSessionPlanUri(normalized);
}

function stripLeadingHtmlComment(text: string): string {
  return text.replace(/^\s*<!--[\s\S]*?-->\s*/u, "");
}

function parseFrontmatterBlock(text: string): { yaml: string; body: string } | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(text);
  if (!match) {
    return undefined;
  }
  return { yaml: match[1] ?? "", body: match[2] ?? "" };
}

function parseSimpleYaml(yaml: string): Record<string, unknown> {
  const lines = yaml.split(/\r?\n/);
  const root: Record<string, unknown> = {};
  let todos: PlanTodo[] | undefined;
  let currentTodo: Partial<PlanTodo> & { status?: string } | undefined;

  const flushTodo = (): void => {
    if (!currentTodo?.content && !currentTodo?.id) {
      currentTodo = undefined;
      return;
    }
    if (!todos) {
      todos = [];
    }
    todos.push({
      id: currentTodo.id ?? `todo-${todos.length + 1}`,
      content: currentTodo.content ?? "",
      status: normalizeTodoStatus(currentTodo.status),
      ...(currentTodo.priority ? { priority: currentTodo.priority as PlanTodo["priority"] } : {}),
    });
    currentTodo = undefined;
  };

  for (const line of lines) {
    if (line.startsWith("todos:")) {
      flushTodo();
      todos = todos ?? [];
      continue;
    }
    const todoItem = /^-\s+id:\s*(.+)$/u.exec(line.trim());
    if (todoItem) {
      flushTodo();
      currentTodo = { id: todoItem[1]!.trim().replace(/^["']|["']$/g, "") };
      continue;
    }
    const todoField = /^\s+(content|title|status|priority):\s*(.+)$/u.exec(line);
    if (todoField && currentTodo) {
      const key = todoField[1]!;
      const value = todoField[2]!.trim().replace(/^["']|["']$/g, "");
      if (key === "content" || key === "title") {
        currentTodo.content = value;
      } else if (key === "status") {
        currentTodo.status = value;
      } else if (key === "priority") {
        currentTodo.priority = value as PlanTodo["priority"];
      }
      continue;
    }
    const top = /^([a-zA-Z0-9_-]+):\s*(.*)$/u.exec(line);
    if (top && !line.startsWith(" ")) {
      flushTodo();
      const key = top[1]!;
      const value = top[2]!.trim().replace(/^["']|["']$/g, "");
      root[key] = value;
    }
  }
  flushTodo();
  if (todos) {
    root.todos = todos;
  }
  return root;
}

export function parsePlanFile(text: string, fallbackName = "Plan"): PlanDocument {
  const fm = parseFrontmatterBlock(stripLeadingHtmlComment(text));
  if (!fm) {
    return { name: fallbackName, overview: "", todos: [], body: text.trim() };
  }
  const meta = parseSimpleYaml(fm.yaml);
  const todos = Array.isArray(meta.todos) ? (meta.todos as PlanTodo[]) : [];
  const sessionId = sessionIdFromPlanMeta(meta);
  return {
    name: typeof meta.name === "string" && meta.name.length > 0 ? meta.name : fallbackName,
    overview: typeof meta.overview === "string" ? meta.overview : "",
    todos: todos.map((todo, index) => ({
      id: todo.id || `todo-${index + 1}`,
      content: todo.content || "",
      status: normalizeTodoStatus(todo.status),
      ...(todo.priority ? { priority: todo.priority } : {}),
    })),
    body: fm.body.trim(),
    ...(sessionId ? { sessionId } : {}),
  };
}

function quoteYaml(value: string): string {
  if (/[:#\n"']/u.test(value)) {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return value;
}

export function serializePlanFile(doc: PlanDocument): string {
  const lines = ["---", `name: ${quoteYaml(doc.name)}`];
  if (doc.overview) {
    lines.push(`overview: ${quoteYaml(doc.overview)}`);
  }
  lines.push("todos:");
  for (const todo of doc.todos) {
    lines.push(`  - id: ${quoteYaml(todo.id)}`);
    lines.push(`    content: ${quoteYaml(todo.content)}`);
    lines.push(`    status: ${todo.status}`);
    if (todo.priority) {
      lines.push(`    priority: ${todo.priority}`);
    }
  }
  lines.push("---", "");
  if (doc.body.length > 0) {
    lines.push(doc.body);
  }
  return `${lines.join("\n")}\n`;
}

export function newTodoId(): string {
  return `todo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}