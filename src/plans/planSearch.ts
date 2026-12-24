import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { isRecognizedPlanUri, parsePlanFile, planDisplayTitle } from "./planFileFormat.ts";
import {
  homePlansDir,
  listGrokSessionPlans,
  mergeRecentPlans,
  type PlanCatalogEntry,
  workspacePlansDir,
} from "./planIndex.ts";

export const PLAN_SEARCH_RESULT_LIMIT = 50;
export { mergeRecentPlans, PLAN_RECENT_LIMIT } from "./planIndex.ts";

async function entryFromPath(full: string, scope: PlanCatalogEntry["scope"]): Promise<PlanCatalogEntry | undefined> {
  try {
    const stat = await nodeFs.stat(full);
    if (!stat.isFile() || !isRecognizedPlanUri(full)) {
      return undefined;
    }
    const text = await nodeFs.readFile(full, "utf8");
    const base = path.basename(full);
    const doc = parsePlanFile(text, base === "plan.md" ? "Plan" : base.replace(/\.plan\.md$/u, ""));
    return {
      uri: full,
      name: planDisplayTitle(doc),
      mtimeMs: stat.mtimeMs,
      scope,
    };
  } catch {
    return undefined;
  }
}

async function allPlanEntries(workspaceRoot: string | undefined): Promise<PlanCatalogEntry[]> {
  const byUri = new Map<string, PlanCatalogEntry>();
  const add = (entry: PlanCatalogEntry | undefined): void => {
    if (entry) {
      byUri.set(entry.uri, entry);
    }
  };

  const workspaceDir = workspacePlansDir(workspaceRoot);
  if (workspaceDir) {
    let names: string[];
    try {
      names = await nodeFs.readdir(workspaceDir);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (!name.endsWith(".plan.md")) {
        continue;
      }
      add(await entryFromPath(path.join(workspaceDir, name), "workspace"));
    }
  }

  try {
    const uris = await vscode.workspace.findFiles("**/.cursor/plans/*.plan.md", "**/node_modules/**", 500);
    for (const uri of uris) {
      if (uri.scheme !== "file") {
        continue;
      }
      add(await entryFromPath(uri.fsPath, "workspace"));
    }
  } catch {
    // no workspace
  }

  const homeDir = homePlansDir();
  try {
    const names = await nodeFs.readdir(homeDir);
    for (const name of names) {
      if (!name.endsWith(".plan.md")) {
        continue;
      }
      add(await entryFromPath(path.join(homeDir, name), "home"));
    }
  } catch {
    // no home plans dir
  }

  for (const entry of await listGrokSessionPlans()) {
    add(entry);
  }

  return [...byUri.values()];
}

function nameMatches(entry: PlanCatalogEntry, lowerQuery: string): boolean {
  const base = path.basename(entry.uri).toLowerCase();
  return (
    entry.name.toLowerCase().includes(lowerQuery) ||
    base.includes(lowerQuery) ||
    entry.uri.toLowerCase().includes(lowerQuery)
  );
}

export async function searchPlanCatalog(
  query: string,
  workspaceRoot: string | undefined,
): Promise<{ recent: PlanCatalogEntry[]; results: PlanCatalogEntry[]; query: string }> {
  const trimmed = query.trim();
  const all = await allPlanEntries(workspaceRoot);
  const recent = mergeRecentPlans(
    all.filter((e) => e.scope === "workspace"),
    all.filter((e) => e.scope === "home"),
  );

  if (!trimmed) {
    return { recent, results: recent, query: "" };
  }

  const lower = trimmed.toLowerCase();
  const hits: PlanCatalogEntry[] = [];

  for (const entry of all) {
    if (nameMatches(entry, lower)) {
      hits.push(entry);
      continue;
    }
    try {
      const text = await nodeFs.readFile(entry.uri, "utf8");
      if (text.toLowerCase().includes(lower)) {
        hits.push(entry);
      }
    } catch {
      // skip
    }
  }

  hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { recent, results: hits.slice(0, PLAN_SEARCH_RESULT_LIMIT), query: trimmed };
}