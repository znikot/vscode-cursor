/**
 * Parse blocking agent interactions and build the replies the CLI expects.
 *
 * AI-assisted: accept Cursor and Grok question, plan, and elicitation payloads.
 * AI-assisted since: 2026-12-24
 */

export interface QuestionOption {
  id: string;
  label: string;
}

export interface AskQuestion {
  id: string;
  prompt: string;
  options: QuestionOption[];
  allowMultiple: boolean;
}

export interface AskQuestionRequest {
  toolCallId?: string;
  title: string;
  questions: AskQuestion[];
}

export interface AskAnswer {
  questionId: string;
  selectedOptionIds: string[];
}

export type AskQuestionResponse =
  | { outcome: { outcome: "answered"; answers: AskAnswer[] } }
  | { outcome: { outcome: "skipped"; reason?: string } }
  | { outcome: { outcome: "cancelled" } };

export interface PlanTodoView {
  id: string;
  content: string;
  status: string;
}

export interface CreatePlanRequest {
  toolCallId?: string;
  name: string;
  overview: string;
  plan: string;
  todos: PlanTodoView[];
  planUri?: string;
}

export type CreatePlanResponse =
  | { outcome: { outcome: "accepted"; planUri?: string } }
  | { outcome: { outcome: "rejected"; reason?: string } }
  | { outcome: { outcome: "cancelled" } };

export interface ExitPlanRequest {
  title: string;
  plan: string;
  planUri?: string;
}

export type ExitPlanDecision = "approve" | "revise" | "quit";

export interface ElicitField {
  name: string;
  title: string;
  type: "string" | "number" | "integer" | "boolean";
  required: boolean;
  enumValues?: string[];
}

export interface ElicitRequestView {
  message: string;
  mode: "form" | "url";
  url?: string;
  fields: ElicitField[];
}

export type ElicitResponse =
  | { action: "accept"; content?: Record<string, unknown> }
  | { action: "decline" }
  | { action: "cancel" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function parseAskQuestionRequest(params: unknown): AskQuestionRequest | undefined {
  if (!isRecord(params)) {
    return undefined;
  }
  const rawQuestions = Array.isArray(params.questions) ? params.questions : [];
  const questions: AskQuestion[] = [];
  for (const [index, entry] of rawQuestions.entries()) {
    if (!isRecord(entry)) {
      continue;
    }
    const prompt = asString(entry.prompt) ?? asString(entry.question) ?? asString(entry.text);
    if (!prompt) {
      continue;
    }
    const options: QuestionOption[] = [];
    const rawOptions = Array.isArray(entry.options) ? entry.options : [];
    for (const [optionIndex, option] of rawOptions.entries()) {
      if (typeof option === "string" && option.trim()) {
        options.push({ id: option, label: option });
        continue;
      }
      if (!isRecord(option)) {
        continue;
      }
      const id = asString(option.id) ?? asString(option.optionId) ?? String(optionIndex);
      const label = asString(option.label) ?? asString(option.name) ?? asString(option.text) ?? id;
      options.push({ id, label });
    }
    questions.push({
      id: asString(entry.id) ?? asString(entry.questionId) ?? `q${index + 1}`,
      prompt,
      options,
      allowMultiple: entry.allowMultiple === true || entry.multiSelect === true,
    });
  }
  if (questions.length === 0) {
    return undefined;
  }
  return {
    title: asString(params.title) ?? "Question",
    questions,
    ...(asString(params.toolCallId) ? { toolCallId: asString(params.toolCallId) } : {}),
  };
}

export function askQuestionResponse(
  action: "answered" | "skipped" | "cancelled",
  answers: AskAnswer[] = [],
  reason?: string,
): AskQuestionResponse {
  if (action === "answered") {
    return { outcome: { outcome: "answered", answers } };
  }
  if (action === "skipped") {
    return { outcome: { outcome: "skipped", ...(reason ? { reason } : {}) } };
  }
  return { outcome: { outcome: "cancelled" } };
}

function parseTodos(raw: unknown): PlanTodoView[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const todos: PlanTodoView[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) {
      continue;
    }
    const content = asString(entry.content) ?? asString(entry.text);
    if (!content) {
      continue;
    }
    todos.push({
      id: asString(entry.id) ?? `todo-${index + 1}`,
      content,
      status: asString(entry.status) ?? "pending",
    });
  }
  return todos;
}

export function parseCreatePlanRequest(params: unknown): CreatePlanRequest | undefined {
  if (!isRecord(params)) {
    return undefined;
  }
  const plan = asString(params.plan) ?? asString(params.planContent) ?? asString(params.content) ?? "";
  const name = asString(params.name) ?? asString(params.title) ?? "Plan";
  if (!plan && !asString(params.overview) && parseTodos(params.todos).length === 0) {
    return undefined;
  }
  return {
    name,
    overview: asString(params.overview) ?? "",
    plan,
    todos: parseTodos(params.todos),
    ...(asString(params.toolCallId) ? { toolCallId: asString(params.toolCallId) } : {}),
    ...(asString(params.planUri) ? { planUri: asString(params.planUri) } : {}),
  };
}

export function createPlanResponse(
  action: "accepted" | "rejected" | "cancelled",
  extra: { planUri?: string; reason?: string } = {},
): CreatePlanResponse {
  if (action === "accepted") {
    return { outcome: { outcome: "accepted", ...(extra.planUri ? { planUri: extra.planUri } : {}) } };
  }
  if (action === "rejected") {
    return { outcome: { outcome: "rejected", ...(extra.reason ? { reason: extra.reason } : {}) } };
  }
  return { outcome: { outcome: "cancelled" } };
}

export function parseExitPlanRequest(params: unknown): ExitPlanRequest {
  const record = isRecord(params) ? params : {};
  return {
    title: asString(record.title) ?? asString(record.name) ?? "Plan approval",
    plan: asString(record.plan) ?? asString(record.planContent) ?? asString(record.content) ?? asString(record.plan_content) ?? "",
    ...(asString(record.planUri) ?? asString(record.plan_file_path) ?? asString(record.path)
      ? { planUri: asString(record.planUri) ?? asString(record.plan_file_path) ?? asString(record.path) }
      : {}),
  };
}

/**
 * Grok treats an unread exit-plan answer as a revision. Send the fields its
 * approval card uses: approve, revise, or quit.
 */
export function exitPlanResponse(decision: ExitPlanDecision, feedback?: string): Record<string, unknown> {
  const outcome = decision === "approve" ? "approved" : decision === "quit" ? "quit" : "revise";
  return {
    outcome,
    decision,
    approved: decision === "approve",
    ...(feedback && feedback.trim() ? { feedback: feedback.trim(), reason: feedback.trim() } : {}),
  };
}

function fieldType(raw: unknown): ElicitField["type"] {
  if (raw === "number" || raw === "integer" || raw === "boolean") {
    return raw;
  }
  return "string";
}

export function parseElicitRequest(params: unknown): ElicitRequestView | undefined {
  if (!isRecord(params)) {
    return undefined;
  }
  const message = asString(params.message) ?? asString(params.title) ?? "MCP server needs input";
  const mode = params.mode === "url" || typeof params.url === "string" ? "url" : "form";
  const schema = isRecord(params.requestedSchema) ? params.requestedSchema : isRecord(params.schema) ? params.schema : undefined;
  const properties = schema && isRecord(schema.properties) ? schema.properties : {};
  const required = new Set(
    Array.isArray(schema?.required) ? schema.required.filter((entry): entry is string => typeof entry === "string") : [],
  );
  const fields: ElicitField[] = [];
  for (const [name, spec] of Object.entries(properties)) {
    if (!isRecord(spec)) {
      continue;
    }
    const enumValues = Array.isArray(spec.enum)
      ? spec.enum.filter((entry): entry is string => typeof entry === "string")
      : undefined;
    fields.push({
      name,
      title: asString(spec.title) ?? asString(spec.description) ?? name,
      type: fieldType(spec.type),
      required: required.has(name),
      ...(enumValues && enumValues.length > 0 ? { enumValues } : {}),
    });
  }
  return {
    message,
    mode,
    fields,
    ...(asString(params.url) ? { url: asString(params.url) } : {}),
  };
}

export function elicitResponse(
  action: "accept" | "decline" | "cancel",
  content?: Record<string, unknown>,
): ElicitResponse {
  if (action === "accept") {
    return { action: "accept", ...(content ? { content } : {}) };
  }
  return { action };
}

export const ASK_METHODS = ["cursor/ask_question", "x.ai/ask_user_question"] as const;
export const CREATE_PLAN_METHODS = ["cursor/create_plan"] as const;
export const EXIT_PLAN_METHODS = ["_x.ai/exit_plan_mode", "x.ai/exit_plan_mode"] as const;
export const ELICIT_METHODS = ["x.ai/mcp/elicit", "elicitation/create"] as const;
