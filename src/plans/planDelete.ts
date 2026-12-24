import * as nodeFs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isGrokSessionPlanUri, isRecognizedPlanUri } from "./planFileFormat.ts";
import { grokSessionsDir, homePlansDir, workspacePlansDir } from "./planIndex.ts";

function toFsPath(raw: string): string {
  if (raw.startsWith("file:")) {
    try {
      return fileURLToPath(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function isInsideDir(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function realpathIfExists(target: string): Promise<string | undefined> {
  try {
    return await nodeFs.realpath(target);
  } catch {
    return undefined;
  }
}

export interface PlanDeleteRoots {
  homePlansDir?: string;
  grokSessionsDir?: string;
}

/**
 * Resolve a plan path that is safe to delete.
 * Accepts only recognized plan files whose real path stays inside the catalog roots.
 */
// AI-assisted: reject plan deletes that escape workspace, home, or Grok session plan directories
export async function resolveDeletablePlanPath(
  planPath: string,
  workspaceRoot: string | undefined,
  roots: PlanDeleteRoots = {},
): Promise<string | undefined> {
  const fsPath = path.resolve(toFsPath(planPath));
  if (!isRecognizedPlanUri(fsPath)) {
    return undefined;
  }
  const realFile = await realpathIfExists(fsPath);
  if (!realFile) {
    return undefined;
  }
  let stat;
  try {
    stat = await nodeFs.stat(realFile);
  } catch {
    return undefined;
  }
  if (!stat.isFile() || !isRecognizedPlanUri(realFile)) {
    return undefined;
  }

  const workspaceDir = workspacePlansDir(workspaceRoot);
  const allowedDirs = [roots.homePlansDir ?? homePlansDir(), roots.grokSessionsDir ?? grokSessionsDir()];
  if (workspaceDir) {
    allowedDirs.unshift(workspaceDir);
  }

  for (const dir of allowedDirs) {
    const realDir = (await realpathIfExists(dir)) ?? path.resolve(dir);
    if (!isInsideDir(realFile, realDir)) {
      continue;
    }
    if (isGrokSessionPlanUri(realFile)) {
      return path.basename(realFile) === "plan.md" ? realFile : undefined;
    }
    if (path.dirname(realFile) === realDir && realFile.endsWith(".plan.md")) {
      return realFile;
    }
  }
  return undefined;
}
