import assert from "node:assert/strict";
import test from "node:test";
import {
  PERMISSION_GRANT_ALLOW_ID,
  agentOptionIdForGrant,
  augmentPermissionOptions,
  exactPermissionGrantKey,
  lookupPermissionGrant,
  permissionGrantKey,
  rememberPermissionGrantDecision,
  type PermissionGrantDecision,
} from "../src/permissionGrants.ts";
import type { RequestPermissionRequest } from "../src/acp/protocol.ts";

function request(
  title: string,
  kind: RequestPermissionRequest["toolCall"]["kind"],
  name?: string,
): RequestPermissionRequest {
  return {
    sessionId: "s1",
    toolCall: { toolCallId: "t1", title, name, kind },
    options: [],
  };
}

test("permissionGrantKey groups web search requests by tool", () => {
  const key = permissionGrantKey({
    sessionId: "s1",
    toolCall: { toolCallId: "t1", title: "Allow web search?", name: "WebSearch", kind: "fetch" },
    options: [],
  });
  assert.equal(key, "tool:web-search");
});

test("web search grants ignore the query in the title", () => {
  const first = request("Web search: 微信 ClawBot iLink webhook 回调 URL getupdates 长轮询", "search");
  const second = request("Web search: 企业微信 智能机器人 url回调 主动推送", "search");
  assert.equal(permissionGrantKey(first), permissionGrantKey(second));
  assert.equal(permissionGrantKey(first), "tool:web-search");
  assert.equal(permissionGrantKey(request("Allow web search?", "other")), "tool:web-search");

  const grants = new Map<string, PermissionGrantDecision>();
  rememberPermissionGrantDecision(grants, first, "allow");
  assert.equal(lookupPermissionGrant(grants, second), "allow");
});

test("legacy web search grants saved per query apply to later searches", () => {
  const grants = new Map<string, PermissionGrantDecision>([
    [
      "search|title:web search: 微信 clawbot ilink webhook 回调 url getupdates 长轮询",
      "allow",
    ],
    ["other|title:allow web search?", "allow"],
  ]);
  const next = request("Web search: a completely different query", "search");
  assert.equal(lookupPermissionGrant(grants, next), "allow");
});

test("fetch grants ignore the requested URL, including legacy entries", () => {
  const first = request("Fetch https://www.zentao.net/book/zentaopmshelp/185.html", "fetch");
  const second = request("Fetch https://developer.work.weixin.qq.com/document/path/101138", "fetch");
  assert.equal(permissionGrantKey(first), permissionGrantKey(second));

  const legacy = new Map<string, PermissionGrantDecision>([
    [exactPermissionGrantKey(first), "allow"],
  ]);
  assert.equal(lookupPermissionGrant(legacy, second), "allow");
});

test("always allow for a shell command applies to other bash commands", () => {
  const first = request("`cd /users/kinz/project && git status`", "execute");
  const second = request("Execute `npm test`", "execute");
  const grants = new Map<string, PermissionGrantDecision>();
  rememberPermissionGrantDecision(grants, first, "allow");
  assert.equal(lookupPermissionGrant(grants, second), "allow");

  const legacy = new Map<string, PermissionGrantDecision>([[exactPermissionGrantKey(first), "allow"]]);
  assert.equal(lookupPermissionGrant(legacy, second), "allow");
});

test("always reject for one shell command stays limited to that command", () => {
  const rejected = request("Execute `rm -rf build`", "execute");
  const other = request("Execute `git status`", "execute");
  const grants = new Map<string, PermissionGrantDecision>();
  rememberPermissionGrantDecision(grants, rejected, "reject");
  assert.equal(lookupPermissionGrant(grants, rejected), "reject");
  assert.equal(lookupPermissionGrant(grants, other), undefined);

  rememberPermissionGrantDecision(grants, other, "allow");
  assert.equal(lookupPermissionGrant(grants, rejected), "reject");
  assert.equal(lookupPermissionGrant(grants, request("Execute `npm test`", "execute")), "allow");

  rememberPermissionGrantDecision(grants, rejected, "allow");
  assert.equal(lookupPermissionGrant(grants, rejected), "allow");
});

test("MCP tool permissions stay specific to that tool", () => {
  const bootstrap = request("ai-development-hub__get_ide_bootstrap", "other");
  const rule = request("ai-development-hub__get_rule", "other");
  const grants = new Map<string, PermissionGrantDecision>();
  rememberPermissionGrantDecision(grants, rule, "allow");
  assert.equal(lookupPermissionGrant(grants, rule), "allow");
  assert.equal(lookupPermissionGrant(grants, bootstrap), undefined);
});

test("conflicting legacy decisions for one tool do not auto-answer", () => {
  const grants = new Map<string, PermissionGrantDecision>([
    ["search|title:web search: first", "allow"],
    ["search|title:web search: second", "reject"],
  ]);
  assert.equal(lookupPermissionGrant(grants, request("Web search: third", "search")), undefined);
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
