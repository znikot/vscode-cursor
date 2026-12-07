/** Message contract between the extension host and the chat webview. */
import type { ChatItem, ContextChip } from "./items.ts";

export interface SessionSummary {
  sessionId: string | null;
  title: string;
  mode: string;
  modes: { id: string; name: string; description?: string }[];
  model: string;
  models: { modelId: string; name: string }[];
  connected: boolean;
  /** Whether the current model exposes a `fast` parameter (Cursor's Fast toggle). */
  fast?: boolean;
}

export interface SessionEntry {
  sessionId: string;
  title: string;
  updatedAt?: string;
}

export interface ViewState {
  session: SessionSummary;
  items: ChatItem[];
  busy: boolean;
  contexts: ContextChip[];
  sessions: SessionEntry[];
  /** True while the ACP process is starting up. */
  connecting: boolean;
  error?: string;
}

export type HostMessage =
  | { type: "state"; state: ViewState }
  | { type: "session"; session: SessionSummary }
  | { type: "item.add"; item: ChatItem }
  | { type: "item.patch"; id: string; patch: Partial<ChatItem> }
  | { type: "item.delta"; id: string; text: string }
  | { type: "busy"; busy: boolean }
  | { type: "contexts"; contexts: ContextChip[] }
  | { type: "sessions"; sessions: SessionEntry[] }
  | { type: "notice"; level: "info" | "warn" | "error"; text: string }
  | { type: "error"; text: string }
  | { type: "cleared" }
  | { type: "insertText"; text: string };

export type WebviewMessage =
  | { type: "ready" }
  | { type: "send"; text: string }
  | { type: "cancel" }
  | { type: "newSession" }
  | { type: "loadSession"; sessionId: string }
  | { type: "listSessions" }
  | { type: "setMode"; modeId: string }
  | { type: "setModel"; modelId: string }
  | { type: "setFast"; enabled: boolean }
  | { type: "pickFile" }
  | { type: "permission"; id: string; optionId: string }
  | { type: "openDiff"; toolId: string; index: number }
  | { type: "openFile"; path: string; line?: number; endLine?: number }
  | { type: "openLink"; href: string }
  | { type: "removeContext"; id: string }
  | { type: "attach" }
  | { type: "retry" }
  | { type: "openSettings" }
  | { type: "showLog" }
  /** The webview caught a script error; surfaced in the agent log. */
  | { type: "webviewError"; message: string; detail?: string };
