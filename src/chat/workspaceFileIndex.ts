import * as path from "node:path";
import type { FileSearchEntry } from "./protocol.ts";

/** Passed to `workspace.findFiles` as `exclude` (glob). */
export const WORKSPACE_FILE_SEARCH_EXCLUDE =
  "**/{node_modules,.git,dist,out,build,.next,.turbo,coverage,.venv,venv,__pycache__,.cache,target}/**";

/** Max files `findFiles` may return when building the index. */
export const WORKSPACE_FILE_INDEX_LIMIT = 20_000;

/** Max rows returned to the @ mention menu per request. */
export const WORKSPACE_FILE_SEARCH_RESULT_LIMIT = 80;

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "out",
  "build",
  ".next",
  ".turbo",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
  "target",
]);

export interface MentionFileSearchParams {
  query: string;
  /** Open editor tabs (absolute paths); earlier paths rank higher (active editor first). */
  prioritizedOpenPaths?: string[];
  /** Build a row when an open tab is not in the workspace index yet. */
  createEntryForPath?: (absolutePath: string) => FileSearchEntry | undefined;
  limit?: number;
}

/** Collect workspace directory paths implied by indexed files (plus empty skipped segments). */
export function directoryPathsFromFiles(rootFsPath: string, fileFsPaths: string[]): string[] {
  const seen = new Set<string>();
  const root = path.normalize(rootFsPath);
  for (const fileFs of fileFsPaths) {
    let dir = path.dirname(path.normalize(fileFs));
    while (dir.startsWith(root) && dir !== root) {
      const rel = pathRelativePosix(root, dir);
      if (rel.length > 0 && !pathHasSkippedSegment(rel)) {
        seen.add(rel);
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }
  return [...seen];
}

function normalizeFsPath(fsPath: string): string {
  return path.normalize(fsPath);
}

function entryIndexByPath(files: FileSearchEntry[], directories: FileSearchEntry[]): Map<string, FileSearchEntry> {
  const map = new Map<string, FileSearchEntry>();
  for (const entry of [...files, ...directories]) {
    map.set(normalizeFsPath(entry.path), entry);
  }
  return map;
}

function pathHasSkippedSegment(relativePosix: string): boolean {
  return relativePosix.split("/").some((segment) => SKIP_DIR_NAMES.has(segment) || segment.startsWith("."));
}

function pathRelativePosix(rootFs: string, targetFs: string): string {
  const rel = path.relative(rootFs, targetFs);
  if (rel.startsWith("..")) {
    return "";
  }
  return rel.split(path.sep).join("/");
}

function openTabPriority(fsPath: string, openPaths: string[] | undefined): number {
  if (!openPaths?.length) {
    return 10_000;
  }
  const normalized = normalizeFsPath(fsPath);
  const index = openPaths.findIndex((entry) => normalizeFsPath(entry) === normalized);
  return index < 0 ? 10_000 : index;
}

function matchRank(entry: FileSearchEntry, needle: string): number {
  if (needle.length === 0) {
    return 0;
  }
  const label = entry.label.toLowerCase();
  const desc = entry.description.toLowerCase();
  if (label === needle) {
    return 0;
  }
  if (label.startsWith(needle)) {
    return 1;
  }
  const baseMatch = label.includes(needle) ? 2 : 99;
  const segment = needle.includes("/") ? needle : `/${needle}`;
  if (desc.includes(needle) || desc.includes(segment)) {
    return Math.min(baseMatch, 3);
  }
  return baseMatch;
}

function sortSearchEntries(
  a: FileSearchEntry,
  b: FileSearchEntry,
  needle: string,
  openPaths: string[] | undefined,
): number {
  const openDiff = openTabPriority(a.path, openPaths) - openTabPriority(b.path, openPaths);
  if (openDiff !== 0) {
    return openDiff;
  }
  const aDir = Boolean(a.isDirectory);
  const bDir = Boolean(b.isDirectory);
  if (aDir !== bDir) {
    return aDir ? 1 : -1;
  }
  const rankDiff = matchRank(a, needle) - matchRank(b, needle);
  if (rankDiff !== 0) {
    return rankDiff;
  }
  const desc = a.description.localeCompare(b.description);
  if (desc !== 0) {
    return desc;
  }
  return a.label.localeCompare(b.label);
}

function openTabOnlyList(
  files: FileSearchEntry[],
  directories: FileSearchEntry[],
  openPaths: string[],
  createEntryForPath: MentionFileSearchParams["createEntryForPath"],
  limit: number,
): FileSearchEntry[] {
  const byPath = entryIndexByPath(files, directories);
  const result: FileSearchEntry[] = [];
  for (const openPath of openPaths) {
    let entry = byPath.get(normalizeFsPath(openPath));
    if (!entry && createEntryForPath) {
      entry = createEntryForPath(openPath);
    }
    if (entry && !entry.isDirectory) {
      result.push(entry);
    }
  }
  return result.slice(0, limit);
}

/** Filter and sort file + directory entries for the @ picker (files before folders). */
export function filterWorkspaceEntries(
  files: FileSearchEntry[],
  directories: FileSearchEntry[],
  params: MentionFileSearchParams | string,
): FileSearchEntry[] {
  const options: MentionFileSearchParams = typeof params === "string" ? { query: params } : params;
  const needle = options.query.trim().toLowerCase();
  const limit = options.limit ?? WORKSPACE_FILE_SEARCH_RESULT_LIMIT;
  const openPaths = options.prioritizedOpenPaths;

  if (needle.length === 0 && openPaths && openPaths.length > 0) {
    return openTabOnlyList(files, directories, openPaths, options.createEntryForPath, limit);
  }

  const pool = [...files, ...directories];
  const matched =
    needle.length === 0
      ? pool
      : pool.filter(
          (entry) =>
            entry.label.toLowerCase().includes(needle) || entry.description.toLowerCase().includes(needle),
        );
  return matched
    .sort((a, b) => sortSearchEntries(a, b, needle, openPaths))
    .slice(0, limit);
}