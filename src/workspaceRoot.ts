import { existsSync } from "node:fs";
import * as path from "node:path";

/**
 * Maps the VS Code workspace to the single `cwd` passed to `cursor-agent acp` (`session/new`, process spawn).
 * - `.code-workspace` (multi-root): directory containing the workspace file (stable monorepo root).
 * - Single folder: the folder that owns the active editor, or the opened folder.
 */
export function resolveAgentWorkspaceCwd(input: {
  workspaceFilePath?: string;
  workspaceFolderPaths: readonly string[];
  activeDocumentPath?: string;
}): string | undefined {
  if (input.workspaceFilePath) {
    return path.dirname(input.workspaceFilePath);
  }
  if (input.activeDocumentPath) {
    const doc = path.normalize(input.activeDocumentPath);
    for (const folder of input.workspaceFolderPaths) {
      const root = path.normalize(folder);
      const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
      if (doc === root || doc.startsWith(prefix)) {
        return root;
      }
    }
  }
  return input.workspaceFolderPaths[0];
}

/** Path from `workspaceCwd()` to a file URI — used for `@` browse navigation (not `asRelativePath`). */
export function pathRelativeToWorkspaceRoot(rootFs: string, targetFs: string): string {
  const root = path.normalize(rootFs);
  const target = path.normalize(targetFs);
  if (target === root) {
    return "";
  }
  const relative = path.relative(root, target);
  if (relative.startsWith("..")) {
    return target.replace(/\\/g, "/");
  }
  return relative.replace(/\\/g, "/");
}

/**
 * Webview browse directory segment, always relative to `workspaceCwd()`.
 * Accepts mistaken absolute paths (with or without a leading slash) from older clients.
 */
/**
 * Map an agent/tool path to a local absolute path (ACP cwd, workspace folders, existing file).
 * Returns the first candidate that exists on disk, otherwise the most likely absolute path.
 */
export function resolveAgentFilePath(
  filePath: string,
  options: { workspaceCwd?: string; workspaceFolderPaths: readonly string[] },
): string {
  const trimmed = filePath.trim();
  if (!trimmed) {
    return trimmed;
  }
  const candidates: string[] = [];
  const push = (value: string): void => {
    const normalized = path.normalize(value);
    if (!candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  if (path.isAbsolute(trimmed)) {
    push(trimmed);
  } else {
    const relative = trimmed.replace(/^[\.\/\\]+/, "");
    if (options.workspaceCwd) {
      push(path.join(options.workspaceCwd, relative));
    }
    for (const folder of options.workspaceFolderPaths) {
      push(path.join(folder, relative));
    }
    if (!path.isAbsolute(trimmed) && trimmed.includes("/")) {
      push(path.normalize(`/${relative}`));
    }
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0] ?? trimmed;
}

export function normalizeBrowseDirectory(rootFs: string, directory: string): string {
  const trimmed = directory.trim();
  if (!trimmed) {
    return "";
  }
  const root = path.normalize(rootFs);
  const slash = trimmed.replace(/\\/g, "/");
  const candidates: string[] = [];
  if (path.isAbsolute(slash)) {
    candidates.push(path.normalize(slash));
  } else {
    const leaf = slash.replace(/^\/+/, "");
    if (leaf.includes("/")) {
      candidates.push(path.normalize(`/${leaf}`));
    }
    candidates.push(path.normalize(path.join(root, leaf)));
  }
  for (const absolute of candidates) {
    if (absolute === root || absolute.startsWith(`${root}${path.sep}`)) {
      return path.relative(root, absolute).replace(/\\/g, "/");
    }
  }
  return slash.replace(/^\/+/, "");
}