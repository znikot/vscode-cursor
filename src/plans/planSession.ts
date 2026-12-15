import type * as vscode from "vscode";
import { lookupPlanSession } from "./planBindings.ts";
import { type PlanDocument, sessionIdFromPlanMeta } from "./planFileFormat.ts";

export function resolvePlanSessionId(
  context: vscode.ExtensionContext,
  planUri: vscode.Uri,
  doc?: Pick<PlanDocument, "sessionId">,
): string | undefined {
  const bound = lookupPlanSession(context, planUri);
  if (bound) {
    return bound;
  }
  return doc?.sessionId;
}