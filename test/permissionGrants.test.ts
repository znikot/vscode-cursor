import assert from "node:assert/strict";
import test from "node:test";
import {
  PERMISSION_GRANT_ALLOW_ID,
  agentOptionIdForGrant,
  augmentPermissionOptions,
  permissionGrantKey,
} from "../src/permissionGrants.ts";

test("permissionGrantKey prefers tool name over title", () => {
  const key = permissionGrantKey({
    sessionId: "s1",
    toolCall: { toolCallId: "t1", title: "Allow web search?", name: "WebSearch", kind: "fetch" },
    options: [],
  });
  assert.equal(key, "fetch|name:websearch");
});

test("augmentPermissionOptions adds global always choices", () => {
  const options = augmentPermissionOptions([
    { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "Reject", kind: "reject_once" },
  ]);
  assert.deepEqual(
    options.map((option) => option.optionId),
    ["allow-once", "reject-once", PERMISSION_GRANT_ALLOW_ID, "cursorAgent:grant:reject"],
  );
});

test("agentOptionIdForGrant maps global allow to the agent allow-once id", () => {
  const agentOptions = [
    { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "Reject", kind: "reject_once" },
  ];
  assert.equal(agentOptionIdForGrant(agentOptions, PERMISSION_GRANT_ALLOW_ID, "allow_always"), "allow-once");
  assert.equal(agentOptionIdForGrant(agentOptions, "allow-once", "allow_once"), "allow-once");
});