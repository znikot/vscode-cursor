import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  buildMentionSearchEntries,
  entriesForOpenTabPaths,
  findWorkspaceHits,
  shouldListWorkspaceName,
} from "../src/chat/workspaceFileSearch.ts";
import type { FileSearchEntry } from "../src/chat/protocol.ts";

test("shouldListWorkspaceName hides dotfiles and heavy directories", () => {
  assert.equal(shouldListWorkspaceName(".env"), false);
  assert.equal(shouldListWorkspaceName("node_modules"), false);
  assert.equal(shouldListWorkspaceName("src"), true);
});

test("entriesForOpenTabPaths keeps editor tab order and skips folders", () => {
  const create = (absolutePath: string): FileSearchEntry => ({
    path: absolutePath,
    label: path.basename(absolutePath),
    description: absolutePath,
    ...(absolutePath.endsWith("/dir") ? { isDirectory: true } : {}),
  });
  const open = ["/p/b.ts", "/p/dir", "/p/a.ts"];
  const results = entriesForOpenTabPaths(open, create, 10);
  assert.deepEqual(
    results.map((entry) => entry.path),
    ["/p/b.ts", "/p/a.ts"],
  );
});

test("findWorkspaceHits walks the tree without indexing the whole workspace upfront", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mention-find-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "src", "deep"), { recursive: true });
  await fs.writeFile(path.join(root, "src", "agent.ts"), "");
  await fs.writeFile(path.join(root, "src", "deep", "needle.txt"), "");
  await fs.mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
  await fs.writeFile(path.join(root, "node_modules", "pkg", "needle.js"), "");

  const hits = await findWorkspaceHits(root, "needle", 50);
  const paths = hits.map((hit) => hit.path);
  assert.ok(paths.some((p) => p.endsWith(`${path.sep}src${path.sep}deep${path.sep}needle.txt`)));
  assert.ok(!paths.some((p) => p.includes("node_modules")));
});

test("buildMentionSearchEntries includes matching open tabs that recursive search missed", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mention-open-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "lib"), { recursive: true });
  await fs.writeFile(path.join(root, "lib", "open-only.ts"), "");
  await fs.writeFile(path.join(root, "lib", "other.ts"), "");

  const createEntry = (absolutePath: string, isDirectory: boolean): FileSearchEntry => ({
    path: absolutePath,
    label: path.basename(absolutePath),
    description: path.relative(root, absolutePath).replace(/\\/g, "/"),
    ...(isDirectory ? { isDirectory: true } : {}),
  });

  const openTab = path.join(root, "lib", "open-only.ts");
  const entries = await buildMentionSearchEntries({
    rootFsPath: root,
    query: "open",
    openPaths: [openTab],
    createEntry,
    limit: 20,
  });
  assert.equal(entries[0]?.path, openTab);
});