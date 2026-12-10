import assert from "node:assert/strict";
import test from "node:test";
import { stripCursorHarnessMarkup } from "../src/chat/transcriptSanitize.ts";

test("stripCursorHarnessMarkup removes system_notification blocks", () => {
  const input =
    "Hello<system_notification>task SIGTERM</system_notification>\n\nworld";
  assert.equal(stripCursorHarnessMarkup(input), "Helloworld");
});

test("stripCursorHarnessMarkup removes system_reminder blocks", () => {
  const input = "<system_reminder>internal</system_reminder>visible";
  assert.equal(stripCursorHarnessMarkup(input), "visible");
});