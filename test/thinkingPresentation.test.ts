import assert from "node:assert/strict";
import test from "node:test";
import {
  thinkToolSummaryLabel,
  thinkingSummaryLabel,
  thoughtBlockOpen,
} from "../src/webview/thinkingPresentation.ts";

test("thoughtBlockOpen matches streaming state", () => {
  assert.equal(thoughtBlockOpen(true), true);
  assert.equal(thoughtBlockOpen(false), false);
});

test("thinkingSummaryLabel shows duration after streaming ends", () => {
  const at = 1_000;
  assert.equal(thinkingSummaryLabel({ streaming: true, at }), "Thinking…");
  assert.equal(
    thinkingSummaryLabel({ streaming: false, at, endedAt: at + 3_400 }),
    "Thought for 3s",
  );
  assert.equal(thinkingSummaryLabel({ streaming: false, at }), "Thought");
});

test("thinkToolSummaryLabel mirrors streamed reasoning labels", () => {
  const at = 5_000;
  assert.equal(thinkToolSummaryLabel("in_progress", at), "Thinking…");
  assert.equal(thinkToolSummaryLabel("completed", at, at + 1_200), "Thought for 1s");
});