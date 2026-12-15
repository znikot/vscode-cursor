import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeTodoStatus,
  parsePlanFile,
  planDisplayTitle,
  planHasPendingBuildWork,
  serializePlanFile,
} from "../src/plans/planFileFormat.ts";
import { mergeRecentPlans } from "../src/plans/planIndex.ts";

test("planHasPendingBuildWork reflects incomplete todos", () => {
  assert.equal(planHasPendingBuildWork([]), false);
  assert.equal(
    planHasPendingBuildWork([
      { id: "1", content: "a", status: "completed" },
      { id: "2", content: "b", status: "cancelled" },
    ]),
    false,
  );
  assert.equal(
    planHasPendingBuildWork([{ id: "1", content: "a", status: "completed" }]),
    false,
  );
  assert.equal(
    planHasPendingBuildWork([{ id: "1", content: "a", status: "in_progress" }]),
    true,
  );
});

test("parse and serialize plan todos", () => {
  const raw = `---
name: Demo
overview: Hello
todos:
  - id: a1
    content: First
    status: pending
  - id: b2
    content: Second
    status: in_progress
---
Body text
`;
  const parsed = parsePlanFile(raw, "fallback");
  assert.equal(parsed.name, "Demo");
  assert.equal(parsed.todos.length, 2);
  assert.equal(parsed.todos[1]?.status, "in_progress");
  const round = serializePlanFile(parsed);
  const again = parsePlanFile(round, "fallback");
  assert.equal(again.todos[0]?.content, "First");
  assert.equal(again.body.trim(), "Body text");
});

test("parsePlanFile strips leading HTML comment (Cursor native plan)", () => {
  const raw = `<!-- 946b590a-dd49-406b-81ad-820062bbbee2 -->
---
todos:
  - id: "route-open-file"
    content: "openFile routes to plan editor"
    status: pending
isProject: false
---
# Plan title

Body paragraph.
`;
  const parsed = parsePlanFile(raw, "fallback");
  assert.equal(parsed.name, "fallback");
  assert.equal(parsed.todos.length, 1);
  assert.equal(parsed.todos[0]?.content, "openFile routes to plan editor");
  assert.match(parsed.body, /^# Plan title/);
  assert.doesNotMatch(parsed.body, /<!--/);
});

test("planDisplayTitle prefers body h1 over name", () => {
  const doc = parsePlanFile(
    `---
name: YamlName
---
# Real Title

Body
`,
    "fallback",
  );
  assert.equal(planDisplayTitle(doc), "Real Title");
  assert.equal(planDisplayTitle({ name: "Only", overview: "", todos: [], body: "" }), "Only");
});

test("normalizeTodoStatus handles aliases and cancelled", () => {
  assert.equal(normalizeTodoStatus("in-progress"), "in_progress");
  assert.equal(normalizeTodoStatus("cancelled"), "cancelled");
});

test("parse cancelled todo status", () => {
  const raw = `---
todos:
  - id: x
    content: Skip
    status: cancelled
---
`;
  const parsed = parsePlanFile(raw, "f");
  assert.equal(parsed.todos[0]?.status, "cancelled");
});

test("mergeRecentPlans keeps ten newest across scopes", () => {
  const workspace = Array.from({ length: 8 }, (_, index) => ({
    uri: `/w/${index}.plan.md`,
    name: `W${index}`,
    mtimeMs: index,
    scope: "workspace" as const,
  }));
  const home = Array.from({ length: 8 }, (_, index) => ({
    uri: `/h/${index}.plan.md`,
    name: `H${index}`,
    mtimeMs: index + 20,
    scope: "home" as const,
  }));
  const recent = mergeRecentPlans(workspace, home);
  assert.equal(recent.length, 10);
  assert.equal(recent[0]?.mtimeMs, 27);
});