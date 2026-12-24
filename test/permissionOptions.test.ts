import assert from "node:assert/strict";
import test from "node:test";
import { normalizePermissionKind, normalizePermissionOptions } from "../src/acp/permissionOptions.ts";
import { inferToolKind } from "../src/acp/toolKind.ts";

test("keeps original Grok option ids while mapping kinds", () => {
  const options = normalizePermissionOptions([
    { optionId: "allow-edits-session", name: "Allow edits for session", kind: "allow_always" },
    { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "Reject", kind: "reject_once" },
    { optionId: "allow_always_bash", name: "Always allow commands", kind: "allow_always_bash" },
  ]);
  assert.deepEqual(
    options.map((option) => option.optionId),
    ["allow-edits-session", "allow-once", "reject-once", "allow_always_bash"],
  );
  assert.equal(options[0]!.kind, "allow_always");
  assert.equal(normalizePermissionKind({ optionId: "reject_always_bash", name: "Never for commands" }), "reject_always");
});

test("infers Grok tool kinds from titles and raw input", () => {
  assert.equal(inferToolKind({ title: "read_file", rawInput: { target_file: "src/a.ts" } }), "read");
  assert.equal(inferToolKind({ title: "grep", rawInput: { pattern: "launch" } }), "search");
  assert.equal(inferToolKind({ title: "search_replace", rawInput: { file_path: "src/a.ts" } }), "edit");
  assert.equal(inferToolKind({ kind: "execute", title: "run_terminal_command", rawInput: { command: "ls" } }), "execute");
});
