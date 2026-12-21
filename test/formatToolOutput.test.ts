import assert from "node:assert/strict";
import test from "node:test";
import { applyToolPatch, formatToolOutput } from "../src/chat/items.ts";

test("formatToolOutput decodes bash byte arrays", () => {
  const bytes = [...Buffer.from("> npm test\nok\n")];
  assert.equal(
    formatToolOutput({ type: "Bash", output: bytes }),
    "> npm test\nok\n",
  );
  assert.equal(formatToolOutput({ output: bytes }), "> npm test\nok\n");
});

test("applyToolPatch uses decoded shell output on the item", () => {
  const item = applyToolPatch(
    {
      kind: "tool",
      id: "t1",
      toolCallId: "c1",
      title: "Execute `npm test`",
      toolKind: "execute",
      status: "completed",
      diffs: [],
      locations: [],
      at: 1,
    },
    { rawOutput: { type: "Bash", output: [...Buffer.from("passed")] } },
  );
  assert.equal(item.output, "passed");
});