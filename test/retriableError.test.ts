import assert from "node:assert/strict";
import test from "node:test";
import {
  inlineRetriableTransportError,
  isRetriableAgentTransportError,
} from "../src/cursor/retriableError.ts";

test("isRetriableAgentTransportError matches common ACP transport failures", () => {
  assert.equal(isRetriableAgentTransportError("RetriableError: Connection stalled"), true);
  assert.equal(
    isRetriableAgentTransportError(
      "RetriableError: [canceled] http/2 stream closed with error code CANCEL (0x8)",
    ),
    true,
  );
  assert.equal(isRetriableAgentTransportError("permission denied"), false);
});

test("inlineRetriableTransportError finds CLI inline error chunks", () => {
  const inline = inlineRetriableTransportError(
    "Partial reply\n\nError: RetriableError: Connection stalled",
  );
  assert.equal(inline, "Connection stalled");
});