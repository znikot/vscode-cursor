import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";
import {
  directoryPathsFromFiles,
  filterWorkspaceEntries,
} from "../src/chat/workspaceFileIndex.ts";
import type { FileSearchEntry } from "../src/chat/protocol.ts";

test("directoryPathsFromFiles collects parent folders and skips node_modules", () => {
  const root = "/proj";
  const files = ["/proj/src/a.ts", "/proj/src/deep/b.ts", "/proj/node_modules/x/y.js"];
  const dirs = directoryPathsFromFiles(root, files).sort();
  assert.deepEqual(dirs, ["src", "src/deep"]);
});

test("filterWorkspaceEntries lists files before directories when unfiltered", () => {
  const files: FileSearchEntry[] = [
    { path: "/p/src/foo.ts", label: "foo.ts", description: "src/foo.ts" },
    { path: "/p/lib/bar.ts", label: "bar.ts", description: "lib/bar.ts" },
  ];
  const directories: FileSearchEntry[] = [
    { path: "/p/src", label: "src", description: "src", isDirectory: true },
  ];
  const results = filterWorkspaceEntries(files, directories, { query: "" });
  assert.equal(results.length, 3);
  assert.ok(!results[0].isDirectory);
  assert.ok(!results[1].isDirectory);
  assert.equal(results[2].isDirectory, true);
});

test("empty query ranks open editor tabs first while keeping the rest of the listing", () => {
  const files: FileSearchEntry[] = [
    { path: "/p/a.ts", label: "a.ts", description: "a.ts" },
    { path: "/p/b.ts", label: "b.ts", description: "b.ts" },
    { path: "/p/c.ts", label: "c.ts", description: "c.ts" },
  ];
  const results = filterWorkspaceEntries(files, [], {
    query: "",
    prioritizedOpenPaths: ["/p/b.ts", "/p/a.ts"],
  });
  assert.deepEqual(
    results.map((entry) => entry.path),
    ["/p/b.ts", "/p/a.ts", "/p/c.ts"],
  );
});

test("empty query can add unsaved open tabs that are missing from the listing", () => {
  const files: FileSearchEntry[] = [{ path: "/p/c.ts", label: "c.ts", description: "c.ts" }];
  const results = filterWorkspaceEntries(files, [], {
    query: "",
    prioritizedOpenPaths: ["/p/active.ts", "/p/c.ts"],
    createEntryForPath: (absolutePath) => ({
      path: absolutePath,
      label: path.basename(absolutePath),
      description: absolutePath,
    }),
  });
  assert.equal(results[0]?.path, "/p/active.ts");
  assert.equal(results[1]?.path, "/p/c.ts");
});

test("filtering ranks open editor tabs ahead of other matches", () => {
  const files: FileSearchEntry[] = [
    { path: "/p/src/foo.ts", label: "foo.ts", description: "src/foo.ts" },
    { path: "/p/lib/foo.ts", label: "foo.ts", description: "lib/foo.ts" },
  ];
  const results = filterWorkspaceEntries(files, [], {
    query: "foo",
    prioritizedOpenPaths: ["/p/lib/foo.ts"],
  });
  assert.equal(results[0]?.path, "/p/lib/foo.ts");
});