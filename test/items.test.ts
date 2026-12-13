import assert from "node:assert/strict";
import test from "node:test";
import { finalizeInterruptedToolItems } from "../src/chat/items.ts";

test("finalizeInterruptedToolItems marks cached running tools as failed", () => {
  const items = finalizeInterruptedToolItems([
    {
      kind: "tool",
      id: "tool-1",
      toolCallId: "call-1",
      title: "Shell",
      toolKind: "execute",
      status: "in_progress",
      diffs: [],
      locations: [],
      at: 1,
    },
    {
      kind: "tool",
      id: "tool-2",
      toolCallId: "call-2",
      title: "Read",
      toolKind: "read",
      status: "completed",
      diffs: [],
      locations: [],
      at: 2,
    },
  ]);
  assert.equal(items[0]?.kind === "tool" && items[0].status, "failed");
  assert.equal(items[1]?.kind === "tool" && items[1].status, "completed");
});