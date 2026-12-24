import * as vscode from "vscode";
import { buildBackendAgentArgs, formatCommandLine } from "./agentArgs.ts";
import { resolveAgentLaunch } from "./agentLaunch.ts";
import { getConfig, workspaceCwd } from "./config.ts";

export interface OpenTerminalOptions {
  cwd?: string;
  location?: "editorSide" | "editorTab" | "panel";
}

/**
 * The optional escape hatch: run the interactive CLI TUI in a VS Code terminal.
 * One terminal per folder is reused. Grok Build and the legacy cursor-agent
 * receive different flags.
 *
 * AI-assisted: launch the detected backend TUI instead of always using cursor-agent flags.
 * AI-assisted since: 2026-12-24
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
        "Grok Build: open a folder first, or set a working directory for the TUI terminal.",
      );
      return undefined;
    }

    const existing = this.terminals.get(cwd);
    if (existing && existing.exitStatus === undefined) {
      existing.show();
      return existing;
    }

    const launch = await resolveAgentLaunch({
      executable: config.executable,
      acpArgs: config.acpArgs,
      trustWorkspace: false,
    });
    const args = buildBackendAgentArgs(launch.backend, {
      args: config.extraArgs,
      mode: config.mode,
      model: config.model || undefined,
      force: config.force,
    });
    const preference = options.location ?? config.terminalLocation;
    const location = preference === "panel" ? vscode.TerminalLocation.Panel : vscode.TerminalLocation.Editor;

    this.log.info(`Launching TUI: ${formatCommandLine(launch.executable, args)} (cwd: ${cwd})`);
    const terminal = vscode.window.createTerminal({
      name: `Grok Build — ${basename(cwd)}`,
      cwd,
      shellPath: launch.executable,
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
  return workspaceCwd();
}

export function basename(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] ?? normalized;
}

/** Terminal profile so `Grok Build` shows up in the terminal "+" dropdown. */
export function registerTerminalProfile(): vscode.Disposable {
  return vscode.window.registerTerminalProfileProvider("cursorAgent.profile", {
    async provideTerminalProfile(): Promise<vscode.TerminalProfile> {
      const config = getConfig();
      const launch = await resolveAgentLaunch({
        executable: config.executable,
        acpArgs: config.acpArgs,
        trustWorkspace: false,
      });
      return new vscode.TerminalProfile({
        name: "Grok Build",
        shellPath: launch.executable,
        shellArgs: buildBackendAgentArgs(launch.backend, {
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
