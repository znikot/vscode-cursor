import type { PermissionOption, RequestPermissionRequest } from "./acp/protocol.ts";

/** Synthetic ids answered client-side; the agent only receives a once-variant. */
export const PERMISSION_GRANT_ALLOW_ID = "cursorAgent:grant:allow";
export const PERMISSION_GRANT_REJECT_ID = "cursorAgent:grant:reject";

export const PERMISSION_GRANTS_STORAGE_KEY = "permissionGrants";

export type PermissionGrantDecision = "allow" | "reject";
export type PermissionGrantsStore = Record<string, PermissionGrantDecision>;

/** Stable key for a permission prompt across sessions and workspaces. */
export function permissionGrantKey(request: RequestPermissionRequest): string {
  const kind = String(request.toolCall.kind ?? "other").toLowerCase();
  const name = request.toolCall.name?.trim().toLowerCase();
  if (name) {
    return `${kind}|name:${name}`;
  }
  const title = String(request.toolCall.title ?? "").trim().toLowerCase();
  return `${kind}|title:${title}`;
}

export function isGlobalGrantOptionId(optionId: string): boolean {
  return optionId === PERMISSION_GRANT_ALLOW_ID || optionId === PERMISSION_GRANT_REJECT_ID;
}

/** Append global Always options when the agent only exposes session-scoped choices. */
export function augmentPermissionOptions(options: PermissionOption[]): PermissionOption[] {
  const out = [...options];
  if (!out.some((option) => option.kind === "allow_always")) {
    out.push({ optionId: PERMISSION_GRANT_ALLOW_ID, name: "Always allow", kind: "allow_always" });
  }
  if (!out.some((option) => option.kind === "reject_always")) {
    out.push({ optionId: PERMISSION_GRANT_REJECT_ID, name: "Always reject", kind: "reject_always" });
  }
  return out;
}

export function pickAllowOption(options: PermissionOption[]): PermissionOption | undefined {
  return (
    options.find((option) => option.kind === "allow_once") ??
    options.find((option) => option.kind === "allow_always") ??
    options.find((option) => option.kind !== "reject_once" && option.kind !== "reject_always")
  );
}

export function pickRejectOption(options: PermissionOption[]): PermissionOption | undefined {
  return (
    options.find((option) => option.kind === "reject_once") ??
    options.find((option) => option.kind === "reject_always")
  );
}

export function grantDecisionForChoice(
  optionId: string,
  optionKind: string | undefined,
): PermissionGrantDecision | undefined {
  if (optionId === PERMISSION_GRANT_ALLOW_ID || optionKind === "allow_always") {
    return "allow";
  }
  if (optionId === PERMISSION_GRANT_REJECT_ID || optionKind === "reject_always") {
    return "reject";
  }
  return undefined;
}

export function agentOptionIdForGrant(
  agentOptions: PermissionOption[],
  optionId: string,
  optionKind: string | undefined,
): string | undefined {
  if (agentOptions.some((option) => option.optionId === optionId)) {
    return optionId;
  }
  if (optionId === PERMISSION_GRANT_ALLOW_ID) {
    return pickAllowOption(agentOptions)?.optionId;
  }
  if (optionId === PERMISSION_GRANT_REJECT_ID) {
    return pickRejectOption(agentOptions)?.optionId;
  }
  if (optionKind === "allow_always") {
    return pickAllowOption(agentOptions)?.optionId;
  }
  if (optionKind === "reject_always") {
    return pickRejectOption(agentOptions)?.optionId;
  }
  return optionId;
}