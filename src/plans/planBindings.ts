import * as vscode from "vscode";
import { workspaceSessionKey } from "../config.ts";

export interface PlanBinding {
  sessionId: string;
  updatedAt: number;
}

const STORAGE_PREFIX = "cursorAgent.planBindings:";

export function planBindingsKey(): string {
  return `${STORAGE_PREFIX}${workspaceSessionKey()}`;
}

export function readPlanBindings(context: vscode.ExtensionContext): Record<string, PlanBinding> {
  return context.workspaceState.get<Record<string, PlanBinding>>(planBindingsKey()) ?? {};
}

export async function bindPlanSession(
  context: vscode.ExtensionContext,
  planUri: vscode.Uri,
  sessionId: string,
): Promise<void> {
  const key = planUri.toString();
  const store = readPlanBindings(context);
  store[key] = { sessionId, updatedAt: Date.now() };
  await context.workspaceState.update(planBindingsKey(), store);
}

export function lookupPlanSession(context: vscode.ExtensionContext, planUri: vscode.Uri): string | undefined {
  return readPlanBindings(context)[planUri.toString()]?.sessionId;
}

// AI-assisted: drop a deleted plan file from the workspace binding table
export async function unbindPlan(context: vscode.ExtensionContext, planUri: vscode.Uri): Promise<void> {
  const key = planUri.toString();
  const store = readPlanBindings(context);
  if (!(key in store)) {
    return;
  }
  delete store[key];
  await context.workspaceState.update(planBindingsKey(), store);
}

// AI-assisted: drop every plan binding that pointed at a deleted session
export async function unbindPlansForSession(context: vscode.ExtensionContext, sessionId: string): Promise<void> {
  const store = readPlanBindings(context);
  let changed = false;
  for (const [planUri, binding] of Object.entries(store)) {
    if (binding.sessionId === sessionId) {
      delete store[planUri];
      changed = true;
    }
  }
  if (changed) {
    await context.workspaceState.update(planBindingsKey(), store);
  }
}

export function lookupPlanUriForSession(
  context: vscode.ExtensionContext,
  sessionId: string,
): vscode.Uri | undefined {
  const store = readPlanBindings(context);
  for (const [planUri, binding] of Object.entries(store)) {
    if (binding.sessionId === sessionId) {
      return vscode.Uri.parse(planUri);
    }
  }
  return undefined;
}