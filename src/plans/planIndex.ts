import * as nodeFs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { parsePlanFile, planDisplayTitle } from "./planFileFormat.ts";

export interface PlanCatalogEntry {
  uri: string;
  name: string;
  mtimeMs: number;
  scope: "workspace" | "home";
}

export const PLAN_RECENT_LIMIT = 10;

export function mergeRecentPlans(workspace: PlanCatalogEntry[], home: PlanCatalogEntry[]): PlanCatalogEntry[] {
  return [...workspace, ...home].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, PLAN_RECENT_LIMIT);
}

async function listPlanDir(dir: string, scope: PlanCatalogEntry["scope"]): Promise<PlanCatalogEntry[]> {
  let names: string[];
  try {
    names = await nodeFs.readdir(dir);
  } catch {
    return [];
  }
  const entries: PlanCatalogEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".plan.md")) {
      continue;
    }
    const full = path.join(dir, name);
    try {
      const stat = await nodeFs.stat(full);
      if (!stat.isFile()) {
        continue;
      }
      const text = await nodeFs.readFile(full, "utf8");
      const doc = parsePlanFile(text, name.replace(/\.plan\.md$/u, ""));
      entries.push({
        uri: full,
        name: planDisplayTitle(doc),
        mtimeMs: stat.mtimeMs,
        scope,
      });
    } catch {
      // skip unreadable
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries;
}

export function homePlansDir(): string {
  return path.join(os.homedir(), ".cursor", "plans");
}

export function workspacePlansDir(workspaceRoot: string | undefined): string | undefined {
  if (!workspaceRoot) {
    return undefined;
  }
  return path.join(workspaceRoot, ".cursor", "plans");
}

export async function scanPlanCatalog(workspaceRoot: string | undefined): Promise<{
  workspace: PlanCatalogEntry[];
  home: PlanCatalogEntry[];
}> {
  const workspaceDir = workspacePlansDir(workspaceRoot);
  const [workspace, home] = await Promise.all([
    workspaceDir ? listPlanDir(workspaceDir, "workspace") : Promise.resolve([]),
    listPlanDir(homePlansDir(), "home"),
  ]);
  return { workspace, home };
}