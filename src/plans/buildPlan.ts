import * as vscode from "vscode";
import type { ChatController } from "../chat/controller.ts";
import { bindPlanSession } from "./planBindings.ts";

export const BUILD_PLAN_PROMPT = `Implement the plan as specified, it is attached for your reference. Do NOT edit the plan file itself.

To-do's from the plan have already been created. Do not create them again. Mark them as in_progress as you work, starting with the first one. Don't stop until you have completed all the to-dos.`;

export async function executeBuildPlan(controller: ChatController, planUri: vscode.Uri): Promise<void> {
  await controller.ensureReady();
  let sessionId = controller.currentSessionId;
  if (!sessionId) {
    await controller.newSession();
    sessionId = controller.currentSessionId;
  }
  if (!sessionId) {
    void vscode.window.showErrorMessage("Cursor Agent: could not start a session for Build.");
    return;
  }
  await bindPlanSession(controller.extensionContext, planUri, sessionId);
  await controller.setMode("agent");
  await controller.submitBuildPlanPrompt(planUri, BUILD_PLAN_PROMPT);
  await vscode.commands.executeCommand("cursorAgent.openChat");
}