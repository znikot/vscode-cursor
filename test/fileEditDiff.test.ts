import assert from "node:assert/strict";
import test from "node:test";
import { buildFileEditDiffPreview, firstChangeLineInNewFile } from "../src/webview/fileEditDiff.ts";

test("buildFileEditDiffPreview shows only changed hunks with context", () => {
  const oldText = ["line1", "keep-a", "keep-b", "old-middle", "keep-c", "keep-d", "line7"].join("\n");
  const newText = ["line1", "keep-a", "keep-b", "new-middle", "keep-c", "keep-d", "line7"].join("\n");
  const result = buildFileEditDiffPreview(oldText, newText, { context: 1, maxRows: 20 });
  assert.equal(result.add, 1);
  assert.equal(result.del, 1);
  assert.deepEqual(
    result.rows.map((row) => (row.kind === "ellipsis" ? "…" : `${row.kind}:${"text" in row ? row.text : ""}`)),
    ["context:keep-b", "del:old-middle", "add:new-middle", "context:keep-c"],
  );
  assert.equal(result.truncated, false);
});

test("buildFileEditDiffPreview treats missing oldText as a new file", () => {
  const result = buildFileEditDiffPreview(undefined, "alpha\nbeta", { maxRows: 10 });
  assert.equal(result.add, 2);
  assert.equal(result.del, 0);
  assert.ok(result.rows.every((row) => row.kind === "add" || row.kind === "ellipsis"));
});

test("buildFileEditDiffPreview skips inline diff for very large files", () => {
  const oldText = `${"line\n".repeat(3_000)}end`;
  const newText = `${"line\n".repeat(2_999)}end\n`;
  const result = buildFileEditDiffPreview(oldText, newText);
  assert.equal(result.oversized, true);
  assert.match(result.rows[0]?.kind === "context" ? result.rows[0].text : "", /too large/i);
});

test("buildFileEditDiffPreview returns firstChangeLine in the same pass", () => {
  const result = buildFileEditDiffPreview("a\nb\nc", "a\nx\nc");
  assert.equal(result.firstChangeLine, 2);
});

test("firstChangeLineInNewFile points at the first inserted line", () => {
  assert.equal(firstChangeLineInNewFile("a\nb\nc\n", "a\nx\nc\n"), 2);
});

test("buildFileEditDiffPreview stats use LCS not index alignment", () => {
  const oldText = "a\nb\nc\n";
  const newText = "x\na\nb\nc\n";
  const result = buildFileEditDiffPreview(oldText, newText);
  assert.equal(result.add, 1);
  assert.equal(result.del, 0);
});