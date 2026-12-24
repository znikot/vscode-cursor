/** Message contract between the extension host and the chat webview. */
import type { ChatItem, ContextChip, UserMessagePart } from "./items.ts";

export interface SessionSummary {
  sessionId: string | null;
  title: string;
  mode: string;
  modes: { id: string; name: string; description?: string }[];
  model: string;
  models: { modelId: string; name: string }[];
  connected: boolean;
  /** Whether the current model exposes a Fast toggle. */
  fastSupported?: boolean;
  /** Whether Fast mode is on (only when `fastSupported`). */
  fast?: boolean;
  /** Whether the connected agent accepts image blocks in prompts. */
  promptImages?: boolean;
  /** Slash commands advertised by the agent (`/name` in the composer). */
  slashCommands?: SlashCommand[];
  /** Context window (ACP) or plan quota (cursor.com); see `SessionUsage.kind`. */
  usage?: SessionUsage;
}

export interface SlashCommand {
  name: string;
  description: string;
}

export interface FileIconView {
  url?: string;
  glyph?: { fontFamily: string; character: string; color?: string };
}

export interface SessionUsage {
  used: number;
  size: number;
  /** Context window from ACP, or plan quota from cursor.com (Orca-style). */
  kind?: "context" | "plan";
  planPools?: { name: string; percent: number }[];
  planUnlimited?: boolean;
  cost?: { amount: number; currency: string };
}

export interface SessionEntry {
  sessionId: string;
  title: string;
  updatedAt?: string;
}

/** One open session in the side rail (tabs). */
export interface OpenSessionTab {
  sessionId: string;
  title: string;
  updatedAt?: string;
  /** When this tab was first opened in the rail (ms). */
  openedAt?: number;
  busy?: boolean;
  connecting?: boolean;
  model?: string;
  mode?: string;
  workspace?: string;
  usage?: SessionUsage;
}

export interface TranscriptUiMeta {
  /** Index of the first row in `items` within the full session transcript. */
  offset: number;
  total: number;
  hasOlder: boolean;
}

export interface PlanCatalogEntryView {
  uri: string;
  name: string;
  mtimeMs: number;
  scope: string;
  sessionId?: string;
}

export interface PlanCatalogPayload {
  /** Up to 10 most recently modified plans (workspace + home). */
  recent: PlanCatalogEntryView[];
}

export interface PlanSearchPayload {
  requestId: number;
  query: string;
  results: PlanCatalogEntryView[];
}

export interface ViewState {
  session: SessionSummary;
  items: ChatItem[];
  /** Set when only a tail slice of the transcript is in `items`; scroll up to load older rows. */
  transcript?: TranscriptUiMeta;
  busy: boolean;
  contexts: ContextChip[];
  sessions: SessionEntry[];
  openTabs: OpenSessionTab[];
  /** True while the ACP process is starting up. */
  connecting: boolean;
  /** Human-readable label while creating or opening a session. */
  sessionLoading?: string;
  error?: string;
  compactChat: boolean;
  planCatalog?: PlanCatalogPayload;
}

export type HostMessage =
  | { type: "state"; state: ViewState }
  | { type: "session"; session: SessionSummary }
  | { type: "item.add"; item: ChatItem; insertBeforeId?: string }
  | { type: "item.patch"; id: string; patch: Partial<ChatItem> }
  | { type: "item.delta"; id: string; text: string }
  | { type: "item.remove"; id: string }
  | { type: "busy"; busy: boolean }
  | { type: "contexts"; contexts: ContextChip[] }
  | { type: "sessions"; sessions: SessionEntry[] }
  | { type: "openTabs"; tabs: OpenSessionTab[] }
  | { type: "sessionLoading"; active: boolean; label?: string }
  | { type: "transcript.prepend"; items: ChatItem[]; hasOlder: boolean; offset: number }
  | { type: "notice"; level: "info" | "warn" | "error"; text: string }
  | { type: "error"; text: string }
  | { type: "cleared" }
  | { type: "planCatalog"; catalog: PlanCatalogPayload }
  | { type: "planSearchResults"; payload: PlanSearchPayload }
  | { type: "insertText"; text: string }
  | { type: "replaceInputRange"; start: number; end: number; text: string }
  | { type: "inlineMentionAdded"; chip: ContextChip }
  | { type: "fileSearchResults"; requestId: number; files: FileSearchEntry[] }
  | {
      type: "fileBrowseResults";
      requestId: number;
      directory: string;
      parentDirectory: string | null;
      files: FileSearchEntry[];
    };

export interface FileSearchEntry {
  path: string;
  label: string;
  description: string;
  isDirectory?: boolean;
  icon?: FileIconView;
}

export type WebviewMessage =
  | { type: "ready" }
  | { type: "send"; text: string; mentions?: ContextChip[]; parts?: UserMessagePart[] }
  | { type: "cancel" }
  | { type: "newSession" }
  | { type: "loadSession"; sessionId: string; forceReload?: boolean }
  | { type: "closeSession"; sessionId: string }
  | { type: "deleteSession"; sessionId: string }
  | { type: "listSessions" }
  | { type: "setMode"; modeId: string }
  | { type: "setModel"; modelId: string }
  | { type: "setFast"; enabled: boolean }
  | { type: "pickFile" }
  | { type: "searchFiles"; query: string; requestId: number }
  | { type: "browseFiles"; directory: string; requestId: number }
  | { type: "selectMention"; path: string }
  | { type: "attachKind"; kind: "selection" | "file" | "diagnostics" | "image" }
  | { type: "attachImage"; mimeType: string; data: string }
  | { type: "permission"; id: string; optionId: string }
  | {
      type: "interaction";
      id: string;
      action: string;
      answers?: { questionId: string; selectedOptionIds: string[] }[];
      feedback?: string;
      content?: Record<string, unknown>;
    }
  | { type: "openDiff"; toolId: string; index: number }
  | { type: "openFile"; path: string; line?: number; endLine?: number }
  | { type: "openLink"; href: string }
  | { type: "openTerminalOutput"; terminalId: string }
  | { type: "removeContext"; id: string }
  | { type: "attach" }
  | { type: "retry" }
  | { type: "openSettings" }
  | { type: "showLog" }
  | { type: "loadOlderTranscript" }
  | { type: "refreshPlanCatalog" }
  | { type: "newPlan" }
  | { type: "openPlan"; path: string }
  | { type: "deletePlan"; path: string }
  | { type: "openPlanSession"; path: string }
  | { type: "openPlanLink"; planUri: string }
  | { type: "searchPlans"; query: string; requestId: number }
  /** The webview caught a script error; surfaced in the agent log. */
  | { type: "webviewError"; message: string; detail?: string };
