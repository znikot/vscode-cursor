import assert from "node:assert/strict";
import test from "node:test";
import {
  collapsibleToolOpen,
  executeToolCommandLine,
  formatToolInputForDisplay,
  showToolInputSection,
  showToolOutputSection,
  toolSummaryHint,
} from "../src/webview/toolPresentation.ts";

test("collapsibleToolOpen is true only while pending or in progress", () => {
  assert.equal(collapsibleToolOpen("pending"), true);
  assert.equal(collapsibleToolOpen("in_progress"), true);
  assert.equal(collapsibleToolOpen("completed"), false);
  assert.equal(collapsibleToolOpen("failed"), false);
});

test("toolSummaryHint surfaces shell command and grep match counts", () => {
  assert.equal(
    toolSummaryHint({
      toolKind: "execute",
      title: "Run command",
      input: JSON.stringify({ command: "npm test" }),
      locations: [],
    }),
    "npm test",
  );
  assert.equal(
    toolSummaryHint({
      toolKind: "search",
      title: "Grep src",
      input: undefined,
      locations: [{ path: "/a.ts" }, { path: "/b.ts" }],
    }),
    "2 matches",
  );
});

test("executeToolCommandLine reads JSON input or Execute title", () => {
  assert.equal(
    executeToolCommandLine({
      toolKind: "execute",
      title: "Execute `git status`",
      input: JSON.stringify({ command: "npm test" }),
    }),
    "npm test",
  );
  assert.equal(
    executeToolCommandLine({
      toolKind: "execute",
      title: "Execute `npm run compile`",
      input: undefined,
    }),
    "npm run compile",
  );
});

test("execute tools hide duplicate input when command is known", () => {
  assert.equal(
    showToolInputSection({
      toolKind: "execute",
      title: "Execute `npm test`",
      input: JSON.stringify({ command: "npm test" }),
      locations: [],
    }),
    false,
  );
});

test("formatToolInputForDisplay prefers command over JSON blob", () => {
  assert.equal(
    formatToolInputForDisplay({
      toolKind: "execute",
      input: JSON.stringify({ command: "ls -la", cwd: "/tmp" }),
    }),
    "$ cd /tmp\n$ ls -la",
  );
});

test("fetch and delete tools hide bulky output in the UI layer", () => {
  assert.equal(showToolOutputSection({ toolKind: "fetch", output: "html", locations: [] }), false);
  assert.equal(showToolOutputSection({ toolKind: "delete", output: "ok", locations: [] }), false);
});

test("search output is hidden when file locations are present", () => {
  assert.equal(
    showToolOutputSection({
      toolKind: "search",
      output: "lots of grep text",
      locations: [{ path: "/x.ts" }],
    }),
    false,
  );
  assert.equal(
    showToolOutputSection({
      toolKind: "execute",
      output: "ok",
      locations: [],
    }),
    true,
  );
});