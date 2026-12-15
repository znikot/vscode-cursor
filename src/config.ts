import * as vscode from "vscode";
import { resolveAgentWorkspaceCwd } from "./workspaceRoot.ts";

export const SETTINGS_SECTION = "cursorAgent";

export interface ResolvedConfig {
  executable: string;
  acpArgs: string[];
  extraArgs: string[];
  mode: "agent" | "plan" | "ask";
  model: string;
  autoConnect: boolean;
  restoreLastSession: boolean;
  autoApprove: "never" | "readOnly" | "always";
  autoApproveModeSwitch: "never" | "always";
  autoOpenPlan: boolean;
  trustWorkspace: boolean;
  maxContextChars: number;
  env: Record<string, string>;
  terminalLocation: "editorSide" | "editorTab" | "panel";
  autoSubmitSelection: boolean;
  bracketedPaste: boolean;
  force: boolean;
  compactChat: boolean;
}

export function getConfig(): ResolvedConfig {
  const config = vscode.workspace.getConfiguration(SETTINGS_SECTION);
  const env = config.get<Record<string, unknown>>("env", {});
  return {
    executable: (config.get<string>("executable", "cursor-agent") || "cursor-agent").trim(),
    acpArgs: nonEmpty(config.get<string[]>("acpArgs", ["acp"])),
    extraArgs: nonEmpty(config.get<string[]>("extraArgs", [])),
    mode: config.get<ResolvedConfig["mode"]>("defaultMode", "agent"),
    model: config.get<string>("model", "").trim(),
    autoConnect: config.get<boolean>("autoConnect", true),
    restoreLastSession: config.get<boolean>("restoreLastSession", false),
    autoApprove: config.get<ResolvedConfig["autoApprove"]>("autoApprove", "never"),
    autoApproveModeSwitch: config.get<ResolvedConfig["autoApproveModeSwitch"]>("autoApproveModeSwitch", "never"),
    autoOpenPlan: config.get<boolean>("autoOpenPlan", false),
    trustWorkspace: config.get<boolean>("trustWorkspace", false),
    maxContextChars: Math.max(2000, config.get<number>("maxContextChars", 60_000)),
    env: Object.fromEntries(
      Object.entries(env)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([key, value]) => [key, value]),
    ),
    terminalLocation: config.get<ResolvedConfig["terminalLocation"]>("terminalLocation", "panel"),
    autoSubmitSelection: config.get<boolean>("autoSubmitSelection", false),
    bracketedPaste: config.get<boolean>("bracketedPaste", true),
    force: config.get<boolean>("force", false),
    compactChat: config.get<boolean>("compactChat", false),
  };
}

function nonEmpty(values: string[]): string[] {
  return values.map((value) => value.trim()).filter((value) => value.length > 0);
}

/** Stable id for persisting the last ACP session (workspace file URI or single-folder URI). */
export function workspaceSessionKey(): string {
  const workspaceFile = vscode.workspace.workspaceFile;
  if (workspaceFile) {
    return workspaceFile.toString();
  }
  return vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? "none";
}

export function workspaceCwd(): string | undefined {
  const workspaceFile = vscode.workspace.workspaceFile;
  const workspaceFilePath =
    workspaceFile && workspaceFile.scheme === "file" ? workspaceFile.fsPath : undefined;
  const workspaceFolderPaths = vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [];
  const active = vscode.window.activeTextEditor;
  const activeDocumentPath =
    active && active.document.uri.scheme === "file" ? active.document.uri.fsPath : undefined;
  return resolveAgentWorkspaceCwd({ workspaceFilePath, workspaceFolderPaths, activeDocumentPath });
}
