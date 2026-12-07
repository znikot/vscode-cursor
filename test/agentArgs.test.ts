import assert from "node:assert/strict";
import test from "node:test";
import { buildAgentArgs, formatCommandLine, parseVersion, quoteArg } from "../src/agentArgs.ts";

test("buildAgentArgs emits nothing for defaults", () => {
  assert.deepEqual(buildAgentArgs(), []);
  assert.deepEqual(buildAgentArgs({ mode: "agent", sandbox: "auto" }), []);
});

test("buildAgentArgs maps mode, model and approval flags", () => {
  assert.deepEqual(
    buildAgentArgs({ mode: "plan", model: "sonnet-4-thinking", force: true, autoReview: true }),
    ["--plan", "--model", "sonnet-4-thinking", "--force", "--auto-review"],
  );
  assert.deepEqual(buildAgentArgs({ mode: "ask" }), ["--mode", "ask"]);
  assert.deepEqual(buildAgentArgs({ sandbox: "enabled", approveMcps: true, trust: true }), [
    "--sandbox",
    "enabled",
    "--approve-mcps",
    "--trust",
  ]);
  assert.deepEqual(buildAgentArgs({ sandbox: "auto" }), []);
});

test("buildAgentArgs keeps the prompt last and extra args before it", () => {
  assert.deepEqual(buildAgentArgs({ args: ["--verbose"], prompt: "fix the build", model: "gpt-5" }), [
    "--model",
    "gpt-5",
    "--verbose",
    "fix the build",
  ]);
});

test("buildAgentArgs handles resume and continue", () => {
  assert.deepEqual(buildAgentArgs({ resume: true }), ["--resume"]);
  assert.deepEqual(buildAgentArgs({ resume: "abc-123" }), ["--resume", "abc-123"]);
  assert.deepEqual(buildAgentArgs({ continueSession: true }), ["--continue"]);
  assert.deepEqual(buildAgentArgs({ resume: "" }), []);
});

test("quoteArg and formatCommandLine produce readable commands", () => {
  assert.equal(quoteArg("--model"), "--model");
  assert.equal(quoteArg("hello world"), '"hello world"');
  assert.equal(formatCommandLine("cursor-agent", ["--plan", "fix it"]), 'cursor-agent --plan "fix it"');
});

test("parseVersion extracts the CLI build version", () => {
  assert.equal(parseVersion("2026.12.04-3564be9\n"), "2026.12.04-3564be9");
  assert.equal(parseVersion("agent 1.2.3"), "1.2.3");
  assert.equal(parseVersion("not a version"), undefined);
});
