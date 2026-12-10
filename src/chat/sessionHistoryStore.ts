import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import type * as vscode from "vscode";
import type { SessionConfigOption } from "../acp/protocol.ts";
import type { ChatItem, ContextChip } from "./items.ts";
import type { SessionSummary, SessionUsage } from "./protocol.ts";

export const SNAPSHOT_FORMAT_VERSION = 1;

/** Persisted UI transcript + session chrome (agent keeps canonical turn state). */
export interface SessionSnapshot {
  items: ChatItem[];
  contexts: ContextChip[];
  title: string;
  mode: string;
  modes: SessionSummary["modes"];
  model: string;
  models: SessionSummary["models"];
  fast: boolean | undefined;
  usage: SessionUsage | undefined;
  configOptions: SessionConfigOption[];
  availableCommands: { name: string; description: string }[];
}

interface PersistedEnvelope {
  v: number;
  sessionId: string;
  workspaceKey: string;
  savedAt: number;
  snapshot: SessionSnapshot;
}

function historyDirFs(context: vscode.ExtensionContext, workspaceKey: string): string {
  const safe = Buffer.from(workspaceKey, "utf8").toString("base64url").slice(0, 96);
  return path.join(context.globalStorageUri.fsPath, "sessionHistory", safe);
}

function snapshotPath(context: vscode.ExtensionContext, workspaceKey: string, sessionId: string): string {
  const safeId = Buffer.from(sessionId, "utf8").toString("base64url").slice(0, 120);
  return path.join(historyDirFs(context, workspaceKey), `${safeId}.json`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseSnapshot(raw: unknown): SessionSnapshot | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const items = raw.items;
  if (!Array.isArray(items)) {
    return undefined;
  }
  return {
    items: items as ChatItem[],
    contexts: Array.isArray(raw.contexts) ? (raw.contexts as ContextChip[]) : [],
    title: typeof raw.title === "string" ? raw.title : "New chat",
    mode: typeof raw.mode === "string" ? raw.mode : "",
    modes: Array.isArray(raw.modes) ? (raw.modes as SessionSnapshot["modes"]) : [],
    model: typeof raw.model === "string" ? raw.model : "",
    models: Array.isArray(raw.models) ? (raw.models as SessionSnapshot["models"]) : [],
    fast: typeof raw.fast === "boolean" ? raw.fast : undefined,
    usage: isRecord(raw.usage) ? (raw.usage as SessionUsage) : undefined,
    configOptions: Array.isArray(raw.configOptions) ? (raw.configOptions as SessionConfigOption[]) : [],
    availableCommands: Array.isArray(raw.availableCommands)
      ? (raw.availableCommands as SessionSnapshot["availableCommands"])
      : [],
  };
}

export async function readPersistedSessionSnapshot(
  context: vscode.ExtensionContext,
  workspaceKey: string,
  sessionId: string,
): Promise<SessionSnapshot | undefined> {
  try {
    const text = await nodeFs.readFile(snapshotPath(context, workspaceKey, sessionId), "utf8");
    const envelope = JSON.parse(text) as PersistedEnvelope;
    if (envelope.v !== SNAPSHOT_FORMAT_VERSION || envelope.sessionId !== sessionId) {
      return undefined;
    }
    return parseSnapshot(envelope.snapshot);
  } catch {
    return undefined;
  }
}

export async function writePersistedSessionSnapshot(
  context: vscode.ExtensionContext,
  workspaceKey: string,
  sessionId: string,
  snapshot: SessionSnapshot,
): Promise<void> {
  await nodeFs.mkdir(historyDirFs(context, workspaceKey), { recursive: true });
  const envelope: PersistedEnvelope = {
    v: SNAPSHOT_FORMAT_VERSION,
    sessionId,
    workspaceKey,
    savedAt: Date.now(),
    snapshot,
  };
  await nodeFs.writeFile(snapshotPath(context, workspaceKey, sessionId), JSON.stringify(envelope), "utf8");
}

export async function deletePersistedSessionSnapshot(
  context: vscode.ExtensionContext,
  workspaceKey: string,
  sessionId: string,
): Promise<void> {
  try {
    await nodeFs.unlink(snapshotPath(context, workspaceKey, sessionId));
  } catch {
    // missing file is fine
  }
}