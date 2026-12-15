import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeTodoSnapshotsIntoDocument,
  normalizeAcpTodoStatus,
  parseTodosFromToolInput,
} from "../src/plans/planTodoSync.ts";

test("normalizeAcpTodoStatus maps TODO_STATUS enums", () => {
  assert.equal(normalizeAcpTodoStatus("TODO_STATUS_IN_PROGRESS"), "in_progress");
  assert.equal(normalizeAcpTodoStatus("TODO_STATUS_COMPLETED"), "completed");
});

test("mergeTodoSnapshotsIntoDocument patches by id when merge", () => {
  const doc = {
    name: "P",
    overview: "",
    body: "",
    todos: [
      { id: "a", content: "First", status: "pending" as const },
      { id: "b", content: "Second", status: "pending" as const },
    ],
  };
  const merged = mergeTodoSnapshotsIntoDocument(
    doc,
    [{ id: "a", content: "First", status: "in_progress" }],
    true,
  );
  assert.equal(merged.todos[0]?.status, "in_progress");
  assert.equal(merged.todos[1]?.status, "pending");
});

test("parseTodosFromToolInput reads updateTodos", () => {
  const parsed = parseTodosFromToolInput({
    _toolName: "updateTodos",
    todos: [{ id: "x", content: "Task", status: "TODO_STATUS_COMPLETED" }],
  });
  assert.ok(parsed);
  assert.equal(parsed!.todos[0]?.status, "completed");
});