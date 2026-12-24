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

export function grokSessionsDir(): string {
  return path.join(os.homedir(), ".grok", "sessions");
}

/** Grok stores one `plan.md` per session directory. */
// AI-assisted: list Grok session plan.md files for the plan menu
export async function listGrokSessionPlans(): Promise<PlanCatalogEntry[]> {
  const root = grokSessionsDir();
  let cwdDirs: string[];
  try {
    cwdDirs = await nodeFs.readdir(root);
  } catch {
    return [];
  }
  const entries: PlanCatalogEntry[] = [];
  for (const cwdName of cwdDirs) {
    const cwdDir = path.join(root, cwdName);
    let sessionDirs: string[];
    try {
      sessionDirs = await nodeFs.readdir(cwdDir);
    } catch {
      continue;
    }
    for (const sessionId of sessionDirs) {
      const full = path.join(cwdDir, sessionId, "plan.md");
      try {
        const stat = await nodeFs.stat(full);
        if (!stat.isFile()) {
          continue;
        }
        const text = await nodeFs.readFile(full, "utf8");
        const doc = parsePlanFile(text, sessionId.slice(0, 8));
        entries.push({
          uri: full,
          name: planDisplayTitle(doc) === "Plan" ? `Plan ${sessionId.slice(0, 8)}` : planDisplayTitle(doc),
          mtimeMs: stat.mtimeMs,
          scope: "home",
        });
      } catch {
        // skip missing plan files
      }
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries;
}

export async function findGrokPlanForSession(sessionId: string): Promise<string | undefined> {
  const plans = await listGrokSessionPlans();
  const suffix = `${path.sep}${sessionId}${path.sep}plan.md`;
  return plans.find((entry) => entry.uri.endsWith(suffix) || entry.uri.includes(`/${sessionId}/plan.md`))?.uri;
}

export async function scanPlanCatalog(workspaceRoot: string | undefined): Promise<{
  workspace: PlanCatalogEntry[];
  home: PlanCatalogEntry[];
}> {
  const workspaceDir = workspacePlansDir(workspaceRoot);
  const [workspace, home, grok] = await Promise.all([
    workspaceDir ? listPlanDir(workspaceDir, "workspace") : Promise.resolve([]),
    listPlanDir(homePlansDir(), "home"),
    listGrokSessionPlans(),
  ]);
  return { workspace, home: [...home, ...grok].sort((a, b) => b.mtimeMs - a.mtimeMs) };
}