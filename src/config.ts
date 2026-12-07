import * as vscode from "vscode";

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
  trustWorkspace: boolean;
  maxContextChars: number;
  env: Record<string, string>;
  terminalLocation: "editorSide" | "editorTab" | "panel";
  autoSubmitSelection: boolean;
  bracketedPaste: boolean;
  force: boolean;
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
  };
}

function nonEmpty(values: string[]): string[] {
  return values.map((value) => value.trim()).filter((value) => value.length > 0);
}

export function workspaceCwd(): string | undefined {
  const active = vscode.window.activeTextEditor;
  if (active && active.document.uri.scheme === "file") {
    const folder = vscode.workspace.getWorkspaceFolder(active.document.uri);
    if (folder) {
      return folder.uri.fsPath;
    }
  }
  const folders = vscode.workspace.workspaceFolders;
  return folders && folders.length > 0 ? folders[0]?.uri.fsPath : undefined;
}
