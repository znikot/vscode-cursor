import assert from "node:assert/strict";
import test from "node:test";
import { mapGrokUsageBody } from "../src/cursor/grokUsage.ts";
import { retriableAgentTransportHint } from "../src/cursor/retriableError.ts";
import { buildGrokAgentArgs } from "../src/agentArgs.ts";
import { isGrokSessionPlanUri, isRecognizedPlanUri } from "../src/plans/planFileFormat.ts";
import { pathToolFileRefs } from "../src/webview/toolPresentation.ts";

test("maps grok usage --json onto the plan usage bar", () => {
  const usage = mapGrokUsageBody({
    status: "ok",
    plan: "Pro",
    usedPercent: 57.52533333333333,
  });
  assert.ok(usage);
  assert.equal(usage!.kind, "plan");
  assert.equal(usage!.size, 100);
  assert.equal(Math.round(usage!.used), 58);
  assert.equal(usage!.planPools?.[0]?.name, "Pro");
  assert.equal(mapGrokUsageBody({ status: "unauthenticated" }), null);
});

test("Grok TUI args avoid legacy plan and force flags", () => {
  assert.deepEqual(buildGrokAgentArgs({ mode: "plan", model: "grok-4.7", force: true }), [
    "--permission-mode",
    "plan",
    "-m",
    "grok-4.7",
    "--always-approve",
  ]);
  assert.deepEqual(buildGrokAgentArgs({ mode: "ask" }), []);
});

test("recognizes Grok session plan files and tool paths", () => {
  const grokPlan = "/Users/me/.grok/sessions/abc/session-1/plan.md";
  assert.equal(isGrokSessionPlanUri(grokPlan), true);
  assert.equal(isRecognizedPlanUri(grokPlan), true);
  assert.equal(isRecognizedPlanUri("/Users/me/.cursor/plans/Ship-abcd1234.plan.md"), true);
  assert.deepEqual(pathToolFileRefs({ locations: [], input: JSON.stringify({ target_file: "src/a.ts" }) }), [
    { path: "src/a.ts" },
  ]);
});

test("retry hints name the active backend", () => {
  assert.match(retriableAgentTransportHint("grok"), /grok login/);
  assert.match(retriableAgentTransportHint("cursor"), /cursor-agent login/);
});
