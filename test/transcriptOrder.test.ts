import assert from "node:assert/strict";
import test from "node:test";
import type { ChatItem } from "../src/chat/items.ts";
import {
  isUserEcho,
  placementForIncomingUserChunk,
} from "../src/chat/transcriptOrder.ts";

function user(id: string, text = id): ChatItem {
  return { kind: "user", id, text, contexts: [], at: 0 };
}

function assistant(id: string): ChatItem {
  return { kind: "assistant", id, text: id, streaming: false, at: 0 };
}

function thinking(id: string): ChatItem {
  return { kind: "thinking", id, text: id, streaming: false, at: 0 };
}

test("placementForIncomingUserChunk appends on an empty transcript", () => {
  assert.deepEqual(placementForIncomingUserChunk([], "hello"), { type: "append" });
});

test("placementForIncomingUserChunk inserts before assistant when replay omitted the user row", () => {
  const items = [assistant("a1")];
  assert.deepEqual(placementForIncomingUserChunk(items, "question A"), { type: "insert", index: 0 });
});

test("placementForIncomingUserChunk appends a new turn after a completed user and assistant pair", () => {
  const items = [user("u1", "A"), assistant("a1")];
  assert.deepEqual(placementForIncomingUserChunk(items, "question B"), { type: "append" });
});

test("placementForIncomingUserChunk pairs late users with the earliest assistant missing a user", () => {
  const items = [assistant("a1"), assistant("a2")];
  assert.deepEqual(placementForIncomingUserChunk(items, "question A"), { type: "insert", index: 0 });

  const afterFirst = [user("u1", "A"), assistant("a1"), assistant("a2")];
  assert.deepEqual(placementForIncomingUserChunk(afterFirst, "question B"), { type: "insert", index: 2 });
});

test("placementForIncomingUserChunk inserts before in-progress agent tail after the previous assistant", () => {
  const items = [user("u1", "A"), assistant("a1"), thinking("t2")];
  assert.deepEqual(placementForIncomingUserChunk(items, "question B"), { type: "insert", index: 2 });
});

test("placementForIncomingUserChunk merges echoed user chunks from the agent", () => {
  const items = [user("u1", "same prompt"), assistant("a1")];
  assert.deepEqual(placementForIncomingUserChunk(items, "same prompt"), { type: "merge", index: 0 });
});

test("isUserEcho treats prefixes as echoes", () => {
  const existing = { kind: "user" as const, id: "u", text: "hello", contexts: [], at: 0 };
  assert.equal(isUserEcho(existing, "hello world"), true);
  assert.equal(isUserEcho(existing, "other"), false);
});

test("replay scramble A→B→C ordering is repaired incrementally", () => {
  let items: ChatItem[] = [];
  const steps: { role: "assistant" | "user"; id: string; text: string }[] = [
    { role: "assistant", id: "a1", text: "reply A" },
    { role: "assistant", id: "a2", text: "reply B" },
    { role: "assistant", id: "a3", text: "reply C" },
    { role: "user", id: "u1", text: "question A" },
    { role: "user", id: "u2", text: "question B" },
    { role: "user", id: "u3", text: "question C" },
  ];
  for (const step of steps) {
    if (step.role === "assistant") {
      items = [...items, assistant(step.id)];
      continue;
    }
    const placement = placementForIncomingUserChunk(items, step.text);
    if (placement.type === "insert") {
      items = [...items.slice(0, placement.index), user(step.id, step.text), ...items.slice(placement.index)];
    } else {
      items = [...items, user(step.id, step.text)];
    }
  }
  assert.deepEqual(items.map((item) => `${item.kind}:${item.kind === "user" ? item.text : item.id}`), [
    "user:question A",
    "assistant:a1",
    "user:question B",
    "assistant:a2",
    "user:question C",
    "assistant:a3",
  ]);
});