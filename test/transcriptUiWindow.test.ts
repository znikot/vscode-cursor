import assert from "node:assert/strict";
import test from "node:test";
import type { ChatItem } from "../src/chat/items.ts";
import {
  initialTranscriptUiOffset,
  olderTranscriptChunk,
  sliceTranscriptForUi,
  TRANSCRIPT_UI_CHUNK,
  TRANSCRIPT_UI_CHUNK_THRESHOLD,
} from "../src/chat/transcriptUiWindow.ts";

function user(id: string): ChatItem {
  return { kind: "user", id, text: id, contexts: [], at: 1 };
}

test("initialTranscriptUiOffset uses full transcript when short", () => {
  assert.equal(initialTranscriptUiOffset(TRANSCRIPT_UI_CHUNK_THRESHOLD), 0);
  assert.equal(initialTranscriptUiOffset(TRANSCRIPT_UI_CHUNK_THRESHOLD + 1), 16);
  assert.equal(initialTranscriptUiOffset(100), 100 - TRANSCRIPT_UI_CHUNK);
});

test("sliceTranscriptForUi returns tail slice and meta when long", () => {
  const items = Array.from({ length: 50 }, (_, index) => user(`u-${index}`));
  const slice = sliceTranscriptForUi(items, initialTranscriptUiOffset(items.length));
  assert.equal(slice.items.length, TRANSCRIPT_UI_CHUNK);
  assert.equal(slice.meta?.total, 50);
  assert.equal(slice.meta?.hasOlder, true);
  assert.equal(slice.meta?.offset, 25);
  assert.equal(slice.items[0]?.kind === "user" && slice.items[0].id, "u-25");
});

test("olderTranscriptChunk steps toward the start", () => {
  const items = Array.from({ length: 50 }, (_, index) => user(`u-${index}`));
  const first = olderTranscriptChunk(items, 25);
  assert.ok(first);
  assert.equal(first.chunk.length, TRANSCRIPT_UI_CHUNK);
  assert.equal(first.newOffset, 0);
  assert.equal(first.hasOlder, false);
  assert.equal(first.chunk[0]?.kind === "user" && first.chunk[0].id, "u-0");
});