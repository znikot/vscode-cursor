import assert from "node:assert/strict";
import test from "node:test";
import { finalizeInterruptedToolItems, sanitizeUserMessageParts } from "../src/chat/items.ts";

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

// AI-assisted: sent user bubbles keep inline mention order and drop malformed parts
test("sanitizeUserMessageParts keeps mention order and rejects empty layouts", () => {
  assert.equal(sanitizeUserMessageParts(undefined), undefined);
  assert.equal(sanitizeUserMessageParts([{ type: "text", text: "only text" }]), undefined);
  assert.deepEqual(
    sanitizeUserMessageParts([
      { type: "text", text: "check \u200b" },
      { type: "mention", mention: { kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" } },
      { type: "text", text: " please" },
      { type: "mention", mention: { label: "" } },
    ]),
    [
      { type: "text", text: "check " },
      { type: "mention", mention: { kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" } },
      { type: "text", text: " please" },
    ],
  );
});
