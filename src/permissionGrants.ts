import type { PermissionOption, RequestPermissionRequest } from "./acp/protocol.ts";

/** Synthetic ids answered client-side; the agent only receives a once-variant. */
export const PERMISSION_GRANT_ALLOW_ID = "cursorAgent:grant:allow";
export const PERMISSION_GRANT_REJECT_ID = "cursorAgent:grant:reject";

export const PERMISSION_GRANTS_STORAGE_KEY = "permissionGrants";

export type PermissionGrantDecision = "allow" | "reject";
export type PermissionGrantsStore = Record<string, PermissionGrantDecision>;

const WEB_SEARCH_GRANT_KEY = "tool:web-search";

/** Kinds whose “always” choice applies to every request of that kind. */
const KIND_SCOPED_GRANTS = new Set(["read", "edit", "delete", "move", "search", "execute", "fetch"]);

function requestKind(request: RequestPermissionRequest): string {
  return String(request.toolCall.kind ?? "other").toLowerCase();
}

function requestTitle(request: RequestPermissionRequest): string {
  return String(request.toolCall.title ?? "").trim().toLowerCase();
}

function isWebSearchTitle(title: string): boolean {
  return title === "allow web search?" || title === "web search" || title.startsWith("web search:");
}

/**
 * Exact key used by earlier versions. It includes the full title, so a search
 * query, URL, or shell command made every request a different grant.
 */
// AI-assisted: keep legacy permission keys readable after changing grant scope
export function exactPermissionGrantKey(request: RequestPermissionRequest): string {
  const kind = requestKind(request);
  const name = request.toolCall.name?.trim().toLowerCase();
  if (name) {
    return `${kind}|name:${name}`;
  }
  return `${kind}|title:${requestTitle(request)}`;
}

/**
 * Category shared by requests of the same tool. Web search and fetch titles
 * embed the query or URL, and command titles embed the command, so those
 * details must not be part of an “always” grant.
 *
 * Returns undefined when the title itself identifies a distinct tool, such as
 * an MCP tool named in an `other` permission request.
 */
export function permissionGrantCategoryKey(request: RequestPermissionRequest): string | undefined {
  const kind = requestKind(request);
  const title = requestTitle(request);
  if (isWebSearchTitle(title)) {
    return WEB_SEARCH_GRANT_KEY;
  }
  if (kind === "fetch" || /^fetch\s+https?:\/\//.test(title)) {
    return "fetch|tool:fetch";
  }
  if (KIND_SCOPED_GRANTS.has(kind)) {
    return `${kind}|tool:${kind}`;
  }
  return undefined;
}

/** Stable key for a permission prompt across sessions and workspaces. */
export function permissionGrantKey(request: RequestPermissionRequest): string {
  return permissionGrantCategoryKey(request) ?? exactPermissionGrantKey(request);
}

function parseStoredKey(key: string): { kind: string; value: string } | undefined {
  const match = /^([^|]+)\|(?:title|name):(.*)$/s.exec(key);
  if (!match) {
    return undefined;
  }
  return { kind: match[1] ?? "", value: match[2] ?? "" };
}

function legacyKeyCategory(key: string): string | undefined {
  const parsed = parseStoredKey(key);
  if (!parsed) {
    return undefined;
  }
  if (isWebSearchTitle(parsed.value)) {
    return WEB_SEARCH_GRANT_KEY;
  }
  if (parsed.kind === "fetch" || /^fetch\s+https?:\/\//.test(parsed.value)) {
    return "fetch|tool:fetch";
  }
  if (KIND_SCOPED_GRANTS.has(parsed.kind)) {
    return `${parsed.kind}|tool:${parsed.kind}`;
  }
  return undefined;
}

function isExecuteRequest(request: RequestPermissionRequest): boolean {
  return requestKind(request) === "execute" && !isWebSearchTitle(requestTitle(request));
}

/**
 * Find a saved always-allow / always-reject decision for this request.
 * Legacy per-query and per-command entries are treated as decisions for the
 * same tool, except a command-specific “always reject”, which stays limited
 * to that command (“don't ask again for this command”).
 */
export function lookupPermissionGrant(
  grants: ReadonlyMap<string, PermissionGrantDecision>,
  request: RequestPermissionRequest,
): PermissionGrantDecision | undefined {
  const exact = exactPermissionGrantKey(request);
  const exactDecision = grants.get(exact);
  if (isExecuteRequest(request) && exactDecision === "reject") {
    return "reject";
  }

  const category = permissionGrantCategoryKey(request);
  if (!category) {
    return exactDecision;
  }

  const categoryDecision = grants.get(category);
  if (categoryDecision) {
    return categoryDecision;
  }

  if (exactDecision === "reject" && !isExecuteRequest(request)) {
    return "reject";
  }
  if (exactDecision === "allow") {
    return "allow";
  }

  let legacy: PermissionGrantDecision | undefined;
  for (const [key, decision] of grants) {
    if (legacyKeyCategory(key) !== category) {
      continue;
    }
    // Command-specific rejections must not reject every other command.
    if (isExecuteRequest(request) && decision === "reject") {
      continue;
    }
    if (legacy && legacy !== decision) {
      return undefined;
    }
    legacy = decision;
  }
  return legacy;
}

/** Save an always decision at the scope described by that choice. */
export function rememberPermissionGrantDecision(
  grants: Map<string, PermissionGrantDecision>,
  request: RequestPermissionRequest,
  decision: PermissionGrantDecision,
): void {
  const exact = exactPermissionGrantKey(request);
  if (decision === "reject" && isExecuteRequest(request)) {
    grants.set(exact, "reject");
    return;
  }

  const key = permissionGrantKey(request);
  grants.set(key, decision);
  if (decision === "allow" && isExecuteRequest(request) && grants.get(exact) === "reject") {
    grants.delete(exact);
  }
}

export function isGlobalGrantOptionId(optionId: string): boolean {
  return optionId === PERMISSION_GRANT_ALLOW_ID || optionId === PERMISSION_GRANT_REJECT_ID;
}

/** Append global Always options when the agent only exposes session-scoped choices. */
export function augmentPermissionOptions(options: PermissionOption[]): PermissionOption[] {
  const out = [...options];
  if (!out.some((option) => option.kind === "allow_always" || option.kind.startsWith("allow_always"))) {
    out.push({ optionId: PERMISSION_GRANT_ALLOW_ID, name: "Always allow", kind: "allow_always" });
  }
  if (!out.some((option) => option.kind === "reject_always" || option.kind.startsWith("reject_always"))) {
    out.push({ optionId: PERMISSION_GRANT_REJECT_ID, name: "Always reject", kind: "reject_always" });
  }
  return out;
}

export function pickAllowOption(options: PermissionOption[]): PermissionOption | undefined {
  return (
    options.find((option) => option.kind === "allow_once") ??
    options.find((option) => option.kind === "allow_always" || option.kind.startsWith("allow")) ??
    options.find((option) => !option.kind.startsWith("reject"))
  );
}

export function pickRejectOption(options: PermissionOption[]): PermissionOption | undefined {
  return (
    options.find((option) => option.kind === "reject_once") ??
    options.find((option) => option.kind === "reject_always" || option.kind.startsWith("reject"))
  );
}

export function grantDecisionForChoice(
  optionId: string,
  optionKind: string | undefined,
): PermissionGrantDecision | undefined {
  if (optionId === PERMISSION_GRANT_ALLOW_ID || optionKind === "allow_always" || optionKind?.startsWith("allow_always")) {
    return "allow";
  }
  if (optionId === PERMISSION_GRANT_REJECT_ID || optionKind === "reject_always" || optionKind?.startsWith("reject_always")) {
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
