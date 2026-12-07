import * as vscode from "vscode";
import { buildAgentArgs, formatCommandLine, type AgentLaunchOptions } from "./agentArgs.ts";
import { getConfig, resolveLaunchOptions } from "./config.ts";

export interface OpenAgentOptions {
  cwd?: string;
  overrides?: Partial<AgentLaunchOptions>;
  location?: "editorSide" | "editorTab" | "panel";
  nameSuffix?: string;
}

/**
 * Owns the interactive agent terminals. One terminal per workspace folder;
 * reopening the same folder reuses (and reveals) the existing terminal.
 */
export class AgentTerminalManager implements vscode.Disposable {
  private readonly terminals = new Map<string, vscode.Terminal>();
  private readonly cwdByTerminal = new Map<vscode.Terminal, string>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly onDidChangeTerminals: vscode.EventEmitter<void>;
  private lastTerminal: vscode.Terminal | undefined;

  constructor(
    private readonly log: vscode.LogOutputChannel,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.onDidChangeTerminals = new vscode.EventEmitter<void>();

    this.disposables.push(
      vscode.window.onDidCloseTerminal((terminal) => {
        for (const [key, value] of this.terminals) {
          if (value === terminal) {
            this.terminals.delete(key);
            this.cwdByTerminal.delete(terminal);
            this.log.info(`Agent terminal closed: ${key}`);
          }
        }
        if (this.lastTerminal === terminal) {
          this.lastTerminal = undefined;
        }
        this.updateContextKey();
      }),
      vscode.window.onDidChangeActiveTerminal(() => this.updateContextKey()),
      this.onDidChangeTerminals,
    );
    this.context.subscriptions.push(...this.disposables);
  }

  /** Fires whenever a tracked terminal opens or closes. */
  get onDidChange(): vscode.Event<void> {
    return this.onDidChangeTerminals.event;
  }

  get activeTerminal(): vscode.Terminal | undefined {
    const active = vscode.window.activeTerminal;
    if (active && this.isTracked(active)) {
      return active;
    }
    return this.lastTerminal;
  }

  hasTerminals(): boolean {
    return this.terminals.size > 0;
  }

  private isTracked(terminal: vscode.Terminal): boolean {
    for (const value of this.terminals.values()) {
      if (value === terminal) {
        return true;
      }
    }
    return false;
  }

  private updateContextKey(): void {
    void vscode.commands.executeCommand("setContext", "cursorAgent.active", this.hasTerminals());
  }

  private resolveLocation(location: OpenAgentOptions["location"]): vscode.TerminalLocation {
    const preference = location ?? getConfig().terminalLocation;
    if (preference === "panel") {
      return vscode.TerminalLocation.Panel;
    }
    return vscode.TerminalLocation.Editor;
  }

  /** Interactive launch in `cwd` (defaults to the first workspace folder). */
  async open(options: OpenAgentOptions = {}): Promise<vscode.Terminal | undefined> {
    const config = getConfig();
    const cwd = options.cwd ?? defaultCwd();
    if (!cwd) {
      void vscode.window.showErrorMessage(
        "Cursor Agent: open a folder or workspace first, or use \"Open Agent Terminal in Folder…\".",
      );
      return undefined;
    }

    const location = this.resolveLocation(options.location);
    const key = `${cwd}::${options.nameSuffix ?? ""}::${location}`;
    const existing = this.terminals.get(key);
    if (existing && existing.exitStatus === undefined) {
      existing.show();
      this.lastTerminal = existing;
      return existing;
    }
    this.terminals.delete(key);

    const launchOptions = resolveLaunchOptions(options.overrides);
    const args = buildAgentArgs(launchOptions);
    const folderName = vscode.workspace.workspaceFolders?.find((folder) => folder.uri.fsPath === cwd)?.name;
    const name = ["Cursor Agent", options.nameSuffix ?? folderName ?? basename(cwd)]
      .filter((part): part is string => Boolean(part))
      .join(" — ");

    this.log.info(`Launching: ${formatCommandLine(config.executable, args)} (cwd: ${cwd})`);

    const terminal = vscode.window.createTerminal({
      name,
      cwd,
      shellPath: config.executable,
      shellArgs: args,
      env: { ...config.env },
      iconPath: new vscode.ThemeIcon("sparkle"),
      location,
      isTransient: true,
    });

    this.terminals.set(key, terminal);
    this.cwdByTerminal.set(terminal, cwd);
    this.lastTerminal = terminal;
    terminal.show(false);

    if (location === vscode.TerminalLocation.Editor && (options.location ?? config.terminalLocation) === "editorSide") {
      // The terminal is now the active editor: move it into the right-hand group.
      try {
        await vscode.commands.executeCommand("workbench.action.moveEditorToRightGroup");
      } catch {
        this.log.debug("Could not move the agent terminal to the right group; leaving it as an editor tab.");
      }
    }

    this.updateContextKey();
    this.onDidChangeTerminals.fire();
    return terminal;
  }

  /** Type text into the agent terminal. Multi-line prompts can use bracketed paste. */
  sendToAgent(text: string, options: { submit?: boolean } = {}): boolean {
    const terminal = this.activeTerminal;
    if (!terminal) {
      return false;
    }
    const submit = options.submit ?? getConfig().autoSubmitSelection;
    const payload =
      getConfig().bracketedPaste && text.includes("\n") ? `\u001b[200~${text}\u001b[201~` : text;
    terminal.sendText(payload, false);
    terminal.show(false);
    if (submit) {
      // Give the TUI a tick to consume the paste before submitting.
      setTimeout(() => {
        if (terminal.exitStatus === undefined) {
          terminal.sendText("\r", false);
        }
      }, 120);
    }
    return true;
  }

  interrupt(): boolean {
    const terminal = this.activeTerminal;
    if (!terminal) {
      return false;
    }
    terminal.sendText("\u0003", false);
    terminal.show(false);
    return true;
  }

  /** Dispose the current session and start a brand new one. */
  async newSession(cwd?: string): Promise<vscode.Terminal | undefined> {
    const terminal = this.activeTerminal;
    const target = cwd ?? (terminal ? this.cwdByTerminal.get(terminal) : undefined) ?? defaultCwd();
    terminal?.dispose();
    return this.open({ cwd: target });
  }

  async restart(): Promise<void> {
    const terminal = this.activeTerminal;
    if (!terminal) {
      await this.open();
      return;
    }
    const cwd = this.cwdByTerminal.get(terminal) ?? defaultCwd();
    terminal.dispose();
    await this.open({ cwd });
  }

  dispose(): void {
    for (const terminal of this.terminals.values()) {
      terminal.dispose();
    }
    this.terminals.clear();
    this.cwdByTerminal.clear();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.onDidChangeTerminals.dispose();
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
  if (folders && folders.length > 0) {
    return folders[0]?.uri.fsPath;
  }
  return undefined;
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
      const args = buildAgentArgs(resolveLaunchOptions());
      const cwd = defaultCwd();
      return new vscode.TerminalProfile({
        name: "Cursor Agent",
        shellPath: config.executable,
        shellArgs: args,
        cwd,
        env: { ...config.env },
        iconPath: new vscode.ThemeIcon("sparkle"),
      });
    },
  });
}
