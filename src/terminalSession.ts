import * as vscode from "vscode";
import { buildAgentArgs, formatCommandLine } from "./agentArgs.ts";
import { getConfig } from "./config.ts";

export interface OpenTerminalOptions {
  cwd?: string;
  location?: "editorSide" | "editorTab" | "panel";
}

/**
 * The optional escape hatch: run the original interactive `cursor-agent` TUI in
 * a VS Code terminal. One terminal per folder is reused.
 */
export class AgentTerminalManager implements vscode.Disposable {
  private readonly terminals = new Map<string, vscode.Terminal>();
  private readonly log: vscode.LogOutputChannel;

  constructor(log: vscode.LogOutputChannel) {
    this.log = log;
  }

  async open(options: OpenTerminalOptions = {}): Promise<vscode.Terminal | undefined> {
    const config = getConfig();
    const cwd = options.cwd ?? defaultCwd();
    if (!cwd) {
      void vscode.window.showErrorMessage(
        "Cursor Agent: open a folder first, or set a working directory for the TUI terminal.",
      );
      return undefined;
    }

    const existing = this.terminals.get(cwd);
    if (existing && existing.exitStatus === undefined) {
      existing.show();
      return existing;
    }

    const args = buildAgentArgs({
      args: config.extraArgs,
      mode: config.mode,
      model: config.model || undefined,
      force: config.force,
    });
    const preference = options.location ?? config.terminalLocation;
    const location = preference === "panel" ? vscode.TerminalLocation.Panel : vscode.TerminalLocation.Editor;

    this.log.info(`Launching TUI: ${formatCommandLine(config.executable, args)} (cwd: ${cwd})`);
    const terminal = vscode.window.createTerminal({
      name: `Cursor Agent — ${basename(cwd)}`,
      cwd,
      shellPath: config.executable,
      shellArgs: args,
      env: { ...config.env },
      iconPath: new vscode.ThemeIcon("sparkle"),
      location,
      isTransient: true,
    });
    this.terminals.set(cwd, terminal);
    terminal.show(false);

    if (location === vscode.TerminalLocation.Editor && preference === "editorSide") {
      try {
        await vscode.commands.executeCommand("workbench.action.moveEditorToRightGroup");
      } catch {
        this.log.debug("could not move the agent terminal to the right group");
      }
    }
    return terminal;
  }

  dispose(): void {
    for (const terminal of this.terminals.values()) {
      terminal.dispose();
    }
    this.terminals.clear();
  }
}

export function defaultCwd(): string | undefined {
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

export function basename(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] ?? normalized;
}

/** Terminal profile so `Cursor Agent` shows up in the terminal "+" dropdown. */
export function registerTerminalProfile(): vscode.Disposable {
  return vscode.window.registerTerminalProfileProvider("cursorAgent.profile", {
    provideTerminalProfile(): vscode.TerminalProfile {
      const config = getConfig();
      return new vscode.TerminalProfile({
        name: "Cursor Agent",
        shellPath: config.executable,
        shellArgs: buildAgentArgs({
          args: config.extraArgs,
          mode: config.mode,
          model: config.model || undefined,
          force: config.force,
        }),
        cwd: defaultCwd(),
        env: { ...config.env },
        iconPath: new vscode.ThemeIcon("sparkle"),
      });
    },
  });
}
