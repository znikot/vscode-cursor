import assert from "node:assert/strict";
import test from "node:test";
import { LineBuffer, parseStreamLine } from "../src/streamParser.ts";

test("parses the init event", () => {
  const event = parseStreamLine(
    '{"type":"system","subtype":"init","apiKeySource":"login","cwd":"/tmp","session_id":"s1","model":"Auto"}',
  );
  assert.deepEqual(event, { kind: "init", sessionId: "s1", model: "Auto", cwd: "/tmp" });
});

test("parses thinking deltas and completion", () => {
  assert.deepEqual(parseStreamLine('{"type":"thinking","subtype":"delta","text":"The"}'), {
    kind: "thinking",
    text: "The",
  });
  assert.deepEqual(parseStreamLine('{"type":"thinking","subtype":"completed","session_id":"s1"}'), {
    kind: "thinkingDone",
  });
});

test("parses assistant messages from content blocks", () => {
  const event = parseStreamLine(
    '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"pong"}]},"session_id":"s1"}',
  );
  assert.deepEqual(event, { kind: "message", role: "assistant", text: "pong" });
});

test("parses tool calls with best-effort name and detail", () => {
  const event = parseStreamLine(
    '{"type":"tool_call","subtype":"started","tool_call":{"readToolCall":{"args":{"path":"/tmp/a.ts"}}}}',
  );
  assert.equal(event?.kind, "tool");
  if (event?.kind === "tool") {
    assert.equal(event.name, "read");
    assert.equal(event.detail, "/tmp/a.ts");
    assert.equal(event.status, "started");
  }
});

test("parses successful and failed results", () => {
  const ok = parseStreamLine(
    '{"type":"result","subtype":"success","duration_ms":2851,"is_error":false,"result":"pong","session_id":"s1"}',
  );
  assert.deepEqual(ok, { kind: "result", ok: true, text: "pong", durationMs: 2851, error: undefined, sessionId: "s1" });

  const failed = parseStreamLine('{"type":"result","subtype":"error","is_error":true,"error":"boom"}');
  assert.equal(failed?.kind, "result");
  if (failed?.kind === "result") {
    assert.equal(failed.ok, false);
    assert.equal(failed.error, "boom");
  }
});

test("unknown and non-JSON lines degrade to raw events", () => {
  assert.deepEqual(parseStreamLine("plain text"), { kind: "raw", line: "plain text" });
  assert.deepEqual(parseStreamLine('{"type":"heartbeat"}'), {
    kind: "raw",
    line: '{"type":"heartbeat"}',
  });
  assert.equal(parseStreamLine("   "), undefined);
});

test("LineBuffer splits chunks on newlines and keeps partials", () => {
  const buffer = new LineBuffer();
  assert.deepEqual(buffer.push('{"a":1}\n{"b"'), ['{"a":1}']);
  assert.deepEqual(buffer.push(':2}\n'), ['{"b":2}']);
  assert.deepEqual(buffer.flush(), []);
});

test("LineBuffer flushes a trailing partial line", () => {
  const buffer = new LineBuffer();
  assert.deepEqual(buffer.push("tail"), []);
  assert.deepEqual(buffer.flush(), ["tail"]);
  assert.deepEqual(buffer.flush(), []);
});
