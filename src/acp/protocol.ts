/**
 * Subset of the Agent Client Protocol (ACP) v1 schema used by this extension.
 * Source: https://github.com/agentclientprotocol/agent-client-protocol
 */

export type SessionId = string;
export type ToolCallId = string;
export type RequestId = number | string;

export interface Implementation {
  name: string;
  title?: string | null;
  version: string;
}

export interface PromptCapabilities {
  image?: boolean;
  audio?: boolean;
  embeddedContext?: boolean;
}

export interface SessionCapabilities {
  list?: Record<string, never>;
  delete?: Record<string, never>;
  resume?: Record<string, never>;
  close?: Record<string, never>;
}

export interface AgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: PromptCapabilities;
  mcpCapabilities?: { http?: boolean; sse?: boolean };
  sessionCapabilities?: SessionCapabilities;
}

export interface AuthMethod {
  id: string;
  name: string;
  description?: string | null;
}

export interface InitializeResponse {
  protocolVersion: number;
  agentCapabilities?: AgentCapabilities;
  authMethods?: AuthMethod[];
  agentInfo?: Implementation;
  /** Agent-specific metadata. Grok Build puts slash commands here. */
  _meta?: Record<string, unknown>;
}

/* ------------------------------- content --------------------------------- */

export interface TextContent {
  type: "text";
  text: string;
  annotations?: unknown;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ResourceLink {
  type: "resource_link";
  name: string;
  uri: string;
  title?: string | null;
  description?: string | null;
  mimeType?: string | null;
  size?: number | null;
}

export interface EmbeddedResource {
  type: "resource";
  resource: { uri: string; text: string; mimeType?: string | null };
}

export type ContentBlock = TextContent | ImageContent | ResourceLink | EmbeddedResource;

/* -------------------------------- session -------------------------------- */

export interface SessionMode {
  id: string;
  name: string;
  description?: string | null;
}

export interface SessionModeState {
  currentModeId: string;
  availableModes: SessionMode[];
}

/** Legacy (pre-configOptions) model state emitted by cursor-agent. */
export interface SessionModel {
  modelId: string;
  name: string;
  description?: string | null;
}

export interface SessionModelState {
  currentModelId: string;
  availableModels: SessionModel[];
}

export interface SessionConfigSelectOption {
  value: string;
  name: string;
  description?: string | null;
}

export interface SessionConfigOption {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: "select" | "boolean";
  currentValue: string | boolean;
  options?: SessionConfigSelectOption[] | Array<{ group: string; name: string; options: SessionConfigSelectOption[] }>;
}

export interface NewSessionResponse {
  sessionId: SessionId;
  modes?: SessionModeState;
  models?: SessionModelState;
  configOptions?: SessionConfigOption[];
}

export interface LoadSessionResponse {
  modes?: SessionModeState;
  models?: SessionModelState;
  configOptions?: SessionConfigOption[];
}

export interface SessionInfo {
  sessionId: SessionId;
  cwd: string;
  title?: string | null;
  updatedAt?: string | null;
}

export interface ListSessionsResponse {
  sessions: SessionInfo[];
}

/* --------------------------------- tools --------------------------------- */

export type ToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export type ToolCallStatus = "pending" | "in_progress" | "completed" | "failed";

export interface ToolCallLocation {
  path: string;
  line?: number | null;
}

export interface DiffContent {
  type: "diff";
  path: string;
  oldText?: string | null;
  newText: string;
}

export interface ContentToolOutput {
  type: "content";
  content: ContentBlock;
}

export interface TerminalRef {
  type: "terminal";
  terminalId: string;
}

export type ToolCallContent = DiffContent | ContentToolOutput | TerminalRef;

export interface ToolCall {
  toolCallId: ToolCallId;
  title: string;
  name?: string | null;
  kind?: ToolKind;
  status?: ToolCallStatus;
  content?: ToolCallContent[];
  locations?: ToolCallLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

export type ToolCallUpdate = Partial<Omit<ToolCall, "toolCallId">> & { toolCallId: ToolCallId };

export interface PlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

export interface Plan {
  entries: PlanEntry[];
}

/* ------------------------------- updates --------------------------------- */

export interface ContentChunk {
  content: ContentBlock;
  messageId?: string | null;
}

export interface SessionUpdateEnvelope {
  sessionId: SessionId;
  update: Record<string, unknown> & { sessionUpdate: string };
}

export interface PermissionOption {
  optionId: string;
  name: string;
  /** ACP kinds, plus Grok ids such as `allow_always_bash` before normalization. */
  kind: string;
}

export interface RequestPermissionRequest {
  sessionId: SessionId;
  toolCall: ToolCallUpdate;
  options: PermissionOption[];
}

export type RequestPermissionResponse =
  | { outcome: { outcome: "cancelled" } }
  | { outcome: { outcome: "selected"; optionId: string } };

export interface PromptUsage {
  used?: number;
  size?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface PromptResponse {
  stopReason: "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";
  usage?: PromptUsage;
  _meta?: Record<string, unknown>;
}

/* --------------------------------- fs ------------------------------------ */

export interface ReadTextFileRequest {
  sessionId: SessionId;
  path: string;
  line?: number | null;
  limit?: number | null;
}

export interface ReadTextFileResponse {
  content: string;
}

export interface WriteTextFileRequest {
  sessionId: SessionId;
  path: string;
  content: string;
}
