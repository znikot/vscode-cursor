import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import type { FileSearchEntry } from "./protocol.ts";
import {
  WORKSPACE_FILE_SEARCH_RESULT_LIMIT,
  filterWorkspaceEntries,
  isSkippedWorkspaceDirName,
} from "./workspaceFileIndex.ts";

const execFileAsync = promisify(execFile);

/** Cap raw paths from recursive search before ranking (not a full workspace scan). */
export const WORKSPACE_FIND_PATH_CAP = 3_000;

const FIND_TIMEOUT_MS = 15_000;

export function shouldListWorkspaceName(name: string): boolean {
  return !name.startsWith(".") && !isSkippedWorkspaceDirName(name);
}

function escapeFindIpathGlob(fragment: string): string {
  return fragment.replace(/[*?[\]\\]/g, "\\$&");
}

function findIpathPattern(needle: string): string {
  const escaped = needle
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => escapeFindIpathGlob(segment))
    .join("*");
  return `*${escaped}*`;
}

function findPruneArgs(): string[] {
  const names = [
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
  ];
  const args: string[] = ["("];
  for (let i = 0; i < names.length; i += 1) {
    if (i > 0) {
      args.push("-o");
    }
    args.push("-name", names[i]!);
  }
  args.push(")", "-prune", "-o");
  return args;
}

function pathHasHiddenOrSkippedSegment(rootFs: string, absolutePath: string): boolean {
  const rel = path.relative(rootFs, absolutePath);
  if (rel.startsWith("..")) {
    return true;
  }
  for (const segment of rel.split(path.sep)) {
    if (segment.startsWith(".") || isSkippedWorkspaceDirName(segment)) {
      return true;
    }
  }
  return false;
}

function splitFindLines(stdout: string, rootFs: string, cap: number): string[] {
  const root = path.normalize(rootFs);
  const paths: string[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const normalized = path.normalize(trimmed);
    if (normalized === root) {
      continue;
    }
    if (pathHasHiddenOrSkippedSegment(root, normalized)) {
      continue;
    }
    paths.push(normalized);
    if (paths.length >= cap) {
      break;
    }
  }
  return paths;
}

export interface FindWorkspaceHit {
  path: string;
  isDirectory: boolean;
}

function mergeFindHits(filePaths: string[], dirPaths: string[], cap: number): FindWorkspaceHit[] {
  const seen = new Set<string>();
  const hits: FindWorkspaceHit[] = [];
  const push = (absPath: string, isDirectory: boolean): void => {
    if (seen.has(absPath)) {
      return;
    }
    seen.add(absPath);
    hits.push({ path: absPath, isDirectory });
  };
  for (const absPath of filePaths) {
    push(absPath, false);
    if (hits.length >= cap) {
      return hits;
    }
  }
  for (const absPath of dirPaths) {
    push(absPath, true);
    if (hits.length >= cap) {
      break;
    }
  }
  return hits;
}

async function findPathsWithSystemFind(rootFs: string, needle: string, cap: number): Promise<FindWorkspaceHit[]> {
  const pattern = findIpathPattern(needle.trim().toLowerCase());
  const sharedTail = [...findPruneArgs(), "-ipath", pattern, "-print"];
  const execOpts = { timeout: FIND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 };
  const run = (type: "f" | "d") =>
    execFileAsync("find", [rootFs, ...sharedTail.slice(0, sharedTail.length - 1), "-type", type, "-print"], execOpts);
  const [filesResult, dirsResult] = await Promise.all([run("f"), run("d")]);
  const filePaths = splitFindLines(filesResult.stdout, rootFs, cap);
  const dirPaths = splitFindLines(dirsResult.stdout, rootFs, cap);
  return mergeFindHits(filePaths, dirPaths, cap);
}

async function findPathsWithWalk(rootFs: string, needle: string, cap: number): Promise<FindWorkspaceHit[]> {
  const root = path.normalize(rootFs);
  const needleLower = needle.trim().toLowerCase();
  const results: FindWorkspaceHit[] = [];
  const stack: string[] = [root];

  const matches = (absPath: string, name: string): boolean => {
    const rel = path.relative(root, absPath).replace(/\\/g, "/");
    return name.toLowerCase().includes(needleLower) || rel.toLowerCase().includes(needleLower);
  };

  while (stack.length > 0 && results.length < cap) {
    const dir = stack.pop()!;
    let entries: Awaited<ReturnType<typeof fs.readdir>>;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!shouldListWorkspaceName(entry.name)) {
        continue;
      }
      const absPath = path.join(dir, entry.name);
      if (matches(absPath, entry.name)) {
        results.push({ path: absPath, isDirectory: entry.isDirectory() });
        if (results.length >= cap) {
          break;
        }
      }
      if (entry.isDirectory()) {
        stack.push(absPath);
      }
    }
  }
  return results;
}

export async function findWorkspaceHits(
  rootFs: string,
  query: string,
  cap = WORKSPACE_FIND_PATH_CAP,
): Promise<FindWorkspaceHit[]> {
  const needle = query.trim();
  if (needle.length === 0 || cap <= 0) {
    return [];
  }
  if (process.platform === "win32") {
    return findPathsWithWalk(rootFs, needle, cap);
  }
  try {
    return await findPathsWithSystemFind(rootFs, needle, cap);
  } catch {
    return findPathsWithWalk(rootFs, needle, cap);
  }
}

export function entriesForOpenTabPaths(
  openPaths: string[],
  createEntry: (absolutePath: string) => FileSearchEntry | undefined,
  limit = WORKSPACE_FILE_SEARCH_RESULT_LIMIT,
): FileSearchEntry[] {
  const result: FileSearchEntry[] = [];
  for (const openPath of openPaths) {
    const entry = createEntry(openPath);
    if (entry && !entry.isDirectory) {
      result.push(entry);
    }
  }
  return result.slice(0, limit);
}

export function sortDirectoryListingEntries(entries: FileSearchEntry[]): FileSearchEntry[] {
  return entries.slice().sort((a, b) => {
    const aDir = Boolean(a.isDirectory);
    const bDir = Boolean(b.isDirectory);
    if (aDir !== bDir) {
      return aDir ? 1 : -1;
    }
    return a.label.localeCompare(b.label);
  });
}

export interface BuildSearchEntriesOptions {
  rootFsPath: string;
  query: string;
  openPaths?: string[];
  createEntry: (absolutePath: string, isDirectory: boolean) => FileSearchEntry | undefined;
  limit?: number;
}

function entryMatchesNeedle(entry: FileSearchEntry, needle: string): boolean {
  const lower = needle.toLowerCase();
  return entry.label.toLowerCase().includes(lower) || entry.description.toLowerCase().includes(lower);
}

/** Non-empty `@` query: recursive search under the workspace root (no `findFiles` index). */
export async function buildMentionSearchEntries(options: BuildSearchEntriesOptions): Promise<FileSearchEntry[]> {
  const limit = options.limit ?? WORKSPACE_FILE_SEARCH_RESULT_LIMIT;
  const needle = options.query.trim();
  const hits = await findWorkspaceHits(options.rootFsPath, needle);
  const files: FileSearchEntry[] = [];
  const directories: FileSearchEntry[] = [];
  const seen = new Set<string>();
  for (const { path: absPath, isDirectory } of hits) {
    const entry = options.createEntry(absPath, isDirectory);
    if (!entry) {
      continue;
    }
    seen.add(path.normalize(absPath));
    if (isDirectory) {
      directories.push(entry);
    } else {
      files.push(entry);
    }
  }
  if (needle.length > 0 && options.openPaths?.length) {
    for (const openPath of options.openPaths) {
      const normalized = path.normalize(openPath);
      if (seen.has(normalized)) {
        continue;
      }
      const entry = options.createEntry(normalized, false);
      if (!entry || entry.isDirectory || !entryMatchesNeedle(entry, needle)) {
        continue;
      }
      seen.add(normalized);
      files.push(entry);
    }
  }
  return filterWorkspaceEntries(files, directories, {
    query: options.query,
    prioritizedOpenPaths: options.openPaths,
    limit,
  });
}