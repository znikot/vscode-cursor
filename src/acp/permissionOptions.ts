/**
 * Normalize permission options from Grok Build and the legacy Cursor CLI.
 *
 * AI-assisted: keep the agent's original option ids while mapping extra Grok kinds.
 * AI-assisted since: 2026-12-24
 */

import type { PermissionOption } from "./protocol.ts";

export type NormalizedPermissionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always"
  | string;

export function normalizePermissionKind(option: { optionId?: string; name?: string; kind?: string }): string {
  const kind = (option.kind ?? "").trim();
  if (kind === "allow_once" || kind === "allow_always" || kind === "reject_once" || kind === "reject_always") {
    return kind;
  }
  const token = `${option.optionId ?? ""} ${option.name ?? ""} ${kind}`.toLowerCase();
  const reject = /\breject|deny|decline|no\b/.test(token);
  const always = /always|session|don't ask|dont ask|never ask/.test(token);
  if (reject) {
    return always ? "reject_always" : "reject_once";
  }
  if (/\ballow|approve|accept|yes|proceed/.test(token) || kind.startsWith("allow")) {
    return always || kind.startsWith("allow_always") || kind.includes("edits") ? "allow_always" : "allow_once";
  }
  if (kind.startsWith("reject")) {
    return always ? "reject_always" : "reject_once";
  }
  return kind || "allow_once";
}

export function normalizePermissionOptions(options: readonly PermissionOption[] | undefined): PermissionOption[] {
  if (!options) {
    return [];
  }
  return options
    .filter((option) => typeof option?.optionId === "string" && option.optionId.length > 0)
    .map((option) => ({
      optionId: option.optionId,
      name: option.name || option.optionId,
      kind: normalizePermissionKind(option) as PermissionOption["kind"],
    }));
}

export function isAllowKind(kind: string | undefined): boolean {
  return typeof kind === "string" && kind.startsWith("allow");
}

export function isRejectKind(kind: string | undefined): boolean {
  return typeof kind === "string" && kind.startsWith("reject");
}

export function isAlwaysKind(kind: string | undefined): boolean {
  return kind === "allow_always" || kind === "reject_always" || (typeof kind === "string" && kind.includes("always"));
}
