import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeTodoSnapshotsIntoDocument,
  normalizeAcpTodoStatus,
  parseTodosFromToolInput,
} from "../src/plans/planTodoSync.ts";
import type { PlanDocument } from "../src/plans/planFileFormat.ts";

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

test("parseTodosFromToolInput reads updateTodos input saved as JSON text", () => {
  const input = JSON.stringify(
    {
      _toolName: "updateTodos",
      todos: [
        {
          id: "console-mail-bind",
          content: "console：我的→链接 邮件手填绑定 API + WorkChannelLinksPage UI",
          status: "TODO_STATUS_COMPLETED",
        },
      ],
    },
    null,
    2,
  );
  const parsed = parseTodosFromToolInput(input);
  assert.ok(parsed);
  assert.equal(parsed!.todos[0]?.id, "console-mail-bind");
  assert.equal(parsed!.todos[0]?.status, "completed");
  assert.equal(parsed!.merge, true);
});

test("parseTodosFromToolInput ignores missing or invalid input", () => {
  assert.equal(parseTodosFromToolInput(undefined), undefined);
  assert.equal(parseTodosFromToolInput("{not json"), undefined);
  assert.equal(parseTodosFromToolInput(JSON.stringify({ _toolName: "read", path: "a.ts" })), undefined);
});

test("partial Update TODOs calls merge by id and keep the other todos", () => {
  let doc: PlanDocument = {
    name: "Mail channel design-a173d17a",
    overview: "",
    body: "# 邮件通道实现设计（mail）",
    todos: [
      { id: "write-design-doc", content: "撰写设计文档", status: "pending" as const },
      { id: "shared-contract", content: "agent-shared 契约", status: "pending" as const },
      { id: "console-mail-bind", content: "console 绑定", status: "pending" as const },
    ],
  };
  const updates = [
    [
      { id: "write-design-doc", content: "撰写设计文档", status: "completed" as const },
      { id: "shared-contract", content: "agent-shared 契约", status: "in_progress" as const },
    ],
    [
      { id: "shared-contract", content: "agent-shared 契约", status: "completed" as const },
    ],
    [
      { id: "console-mail-bind", content: "console 绑定", status: "completed" as const },
    ],
  ];
  for (const update of updates) {
    const parsed = parseTodosFromToolInput(JSON.stringify({ _toolName: "updateTodos", todos: update.map((todo) => ({
      ...todo,
      status: todo.status === "completed" ? "TODO_STATUS_COMPLETED" : "TODO_STATUS_IN_PROGRESS",
    })) }));
    assert.ok(parsed);
    doc = mergeTodoSnapshotsIntoDocument(doc, parsed!.todos, parsed!.merge);
  }
  assert.deepEqual(
    doc.todos.map((todo) => [todo.id, todo.status]),
    [
      ["write-design-doc", "completed"],
      ["shared-contract", "completed"],
      ["console-mail-bind", "completed"],
    ],
  );
  assert.equal(doc.body, "# 邮件通道实现设计（mail）");
});