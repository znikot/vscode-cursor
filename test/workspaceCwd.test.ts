import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeBrowseDirectory,
  pathRelativeToWorkspaceRoot,
  resolveAgentFilePath,
  resolveAgentWorkspaceCwd,
} from "../src/workspaceRoot.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

test("resolveAgentWorkspaceCwd uses the .code-workspace parent directory", () => {
  const cwd = resolveAgentWorkspaceCwd({
    workspaceFilePath: "/repo/monorepo.code-workspace",
    workspaceFolderPaths: ["/repo/pkg-a", "/repo/pkg-b"],
    activeDocumentPath: "/repo/pkg-b/src/index.ts",
  });
  assert.equal(cwd, "/repo");
});

test("resolveAgentWorkspaceCwd prefers the active editor root for a single folder", () => {
  const cwd = resolveAgentWorkspaceCwd({
    workspaceFolderPaths: ["/repo/pkg-a", "/repo/pkg-b"],
    activeDocumentPath: "/repo/pkg-b/src/index.ts",
  });
  assert.equal(cwd, "/repo/pkg-b");
});

test("resolveAgentWorkspaceCwd falls back to the first folder", () => {
  const cwd = resolveAgentWorkspaceCwd({
    workspaceFolderPaths: ["/repo/pkg-a", "/repo/pkg-b"],
  });
  assert.equal(cwd, "/repo/pkg-a");
});

test("pathRelativeToWorkspaceRoot is relative to workspace cwd, not workspace folder", () => {
  const root = "/home/coder/code/ai-project";
  assert.equal(pathRelativeToWorkspaceRoot(root, `${root}/agent-app`), "agent-app");
});

test("resolveAgentFilePath resolves relative paths against workspace cwd and folders", () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-cursor-ws-"));
  const pkg = path.join(root, "pkg");
  mkdirSync(pkg, { recursive: true });
  const file = path.join(pkg, "src", "a.ts");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "export const a = 1;\n", "utf8");
  try {
    assert.equal(
      resolveAgentFilePath("pkg/src/a.ts", { workspaceCwd: root, workspaceFolderPaths: [pkg] }),
      file,
    );
    assert.equal(resolveAgentFilePath("src/a.ts", { workspaceCwd: pkg, workspaceFolderPaths: [pkg] }), file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("normalizeBrowseDirectory recovers absolute paths sent without a leading slash", () => {
  const root = "/home/coder/code/ai-project";
  assert.equal(
    normalizeBrowseDirectory(root, "home/coder/code/ai-project/agent-browser-ext"),
    "agent-browser-ext",
  );
  assert.equal(normalizeBrowseDirectory(root, "agent-app"), "agent-app");
  assert.equal(normalizeBrowseDirectory(root, "/home/coder/code/ai-project/agent-app"), "agent-app");
});