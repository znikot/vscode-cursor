import * as vscode from "vscode";
import { errorMessage } from "../util/errors.ts";

export const PLAN_EDITOR_VIEW_TYPE = "cursorAgent.planEditor";

export async function openPlanInEditor(
  uri: vscode.Uri,
  log?: vscode.LogOutputChannel,
): Promise<void> {
  try {
    await vscode.commands.executeCommand("vscode.openWith", uri, PLAN_EDITOR_VIEW_TYPE, {
      preview: false,
      viewColumn: vscode.ViewColumn.One,
    });
  } catch (error) {
    log?.warn(`openWith plan editor failed for ${uri.fsPath}: ${errorMessage(error)}`);
    void vscode.window.showWarningMessage(
      "Grok Build: could not open the plan in Grok Build Plan. Try reloading the window or Reopen Editor With → Grok Build Plan.",
    );
  }
}