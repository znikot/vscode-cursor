/**
 * Resolve which CLI to spawn for ACP and the TUI.
 *
 * AI-assisted: prefer Grok Build when the default executable is left unchanged.
 * AI-assisted since: 2026-12-24
 */

import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import {
  acpArgsForBackend,
  classifyBackend,
  isDefaultAcpArgs,
  isDefaultExecutable,
  withTrustArgs,
  type AgentBackend,
} from "./agentBackend.ts";

const execFileAsync = promisify(execFile);

export interface LaunchRequest {
  executable: string;
  acpArgs: string[];
  trustWorkspace: boolean;
}

export interface ResolvedLaunch {
  backend: AgentBackend;
  executable: string;
  acpArgs: string[];
  args: string[];
  version?: string;
}

export interface LaunchResolverDeps {
  env?: NodeJS.ProcessEnv;
  home?: string;
  fileExists?: (path: string) => boolean;
  readVersion?: (executable: string) => Promise<string | undefined>;
}

function defaultFileExists(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function extraBinDirs(home = homedir()): string[] {
  return [join(home, ".local", "bin"), join(home, ".grok", "bin")];
}

/** Locate a bare command on PATH plus the usual user bin directories. */
export function findExecutable(
  name: string,
  deps: LaunchResolverDeps = {},
): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) {
    return undefined;
  }
  const exists = deps.fileExists ?? defaultFileExists;
  if (trimmed.includes("/") || trimmed.includes("\\") || isAbsolute(trimmed)) {
    return exists(trimmed) ? trimmed : undefined;
  }
  const env = deps.env ?? process.env;
  const dirs = [
    ...(env.PATH ?? "").split(delimiter).filter((dir) => dir.length > 0),
    ...extraBinDirs(deps.home),
  ];
  const extensions = process.platform === "win32" ? ["", ".exe", ".cmd"] : [""];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    for (const ext of extensions) {
      const candidate = join(dir, `${trimmed}${ext}`);
      if (exists(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

export async function readCliVersion(
  executable: string,
  deps: LaunchResolverDeps = {},
): Promise<string | undefined> {
  if (deps.readVersion) {
    return deps.readVersion(executable);
  }
  try {
    const { stdout, stderr } = await execFileAsync(executable, ["--version"], {
      timeout: 8_000,
      env: deps.env ?? process.env,
    });
    const text = `${stdout}\n${stderr}`.trim();
    return text.length > 0 ? text : undefined;
  } catch {
    return undefined;
  }
}

async function classifyExecutable(
  executable: string,
  deps: LaunchResolverDeps,
): Promise<{ backend: AgentBackend; version?: string }> {
  const version = await readCliVersion(executable, deps);
  return {
    backend: classifyBackend(version ?? "", executable),
    ...(version ? { version } : {}),
  };
}

/**
 * Default settings prefer a runnable `grok`. An explicit executable or a
 * customized `acpArgs` list is kept, then classified by `--version`.
 */
export async function resolveAgentLaunch(
  request: LaunchRequest,
  deps: LaunchResolverDeps = {},
): Promise<ResolvedLaunch> {
  const configured = request.executable.trim() || "cursor-agent";
  const auto =
    isDefaultExecutable(configured) && isDefaultAcpArgs(request.acpArgs);

  let executable = configured;
  if (auto) {
    const grok = findExecutable("grok", deps);
    if (grok) {
      const grokClass = await classifyExecutable(grok, deps);
      if (grokClass.backend === "grok") {
        executable = grok;
      }
    }
    if (executable === configured) {
      executable = findExecutable(configured, deps) ?? configured;
    }
  } else if (!configured.includes("/") && !configured.includes("\\") && !isAbsolute(configured)) {
    executable = findExecutable(configured, deps) ?? configured;
  }

  const classified = await classifyExecutable(executable, deps);
  const acpArgs = acpArgsForBackend(classified.backend, request.acpArgs);
  return {
    backend: classified.backend,
    executable,
    acpArgs,
    args: withTrustArgs(classified.backend, acpArgs, request.trustWorkspace),
    ...(classified.version ? { version: classified.version } : {}),
  };
}
