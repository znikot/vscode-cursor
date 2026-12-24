import assert from "node:assert/strict";
import test from "node:test";
import {
  askQuestionResponse,
  createPlanResponse,
  elicitResponse,
  exitPlanResponse,
  parseAskQuestionRequest,
  parseCreatePlanRequest,
  parseElicitRequest,
  parseExitPlanRequest,
} from "../src/acp/interactions.ts";

test("parses single and multi-select questions", () => {
  const parsed = parseAskQuestionRequest({
    title: "Pick one",
    questions: [
      {
        id: "q1",
        prompt: "Which path?",
        options: [{ id: "a", label: "A" }, "B"],
      },
      {
        questionId: "q2",
        question: "Which extras?",
        multiSelect: true,
        options: [{ optionId: "x", name: "X" }],
      },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed!.questions.length, 2);
  assert.equal(parsed!.questions[0]!.allowMultiple, false);
  assert.equal(parsed!.questions[1]!.allowMultiple, true);
  assert.deepEqual(askQuestionResponse("answered", [{ questionId: "q1", selectedOptionIds: ["a"] }]), {
    outcome: { outcome: "answered", answers: [{ questionId: "q1", selectedOptionIds: ["a"] }] },
  });
  assert.deepEqual(askQuestionResponse("skipped"), { outcome: { outcome: "skipped" } });
  assert.deepEqual(askQuestionResponse("cancelled"), { outcome: { outcome: "cancelled" } });
});

test("parses plan approval payloads from Cursor and Grok", () => {
  const created = parseCreatePlanRequest({
    name: "Ship it",
    overview: "Do the work",
    plan: "# Plan",
    todos: [{ id: "t1", content: "Write tests", status: "pending" }],
  });
  assert.equal(created?.name, "Ship it");
  assert.equal(created?.todos[0]?.content, "Write tests");
  assert.deepEqual(createPlanResponse("accepted", { planUri: "file:///tmp/a.plan.md" }), {
    outcome: { outcome: "accepted", planUri: "file:///tmp/a.plan.md" },
  });

  const exit = parseExitPlanRequest({ planContent: "# Native plan", path: "/tmp/plan.md" });
  assert.equal(exit.plan, "# Native plan");
  assert.equal(exit.planUri, "/tmp/plan.md");
  assert.deepEqual(exitPlanResponse("approve"), { outcome: "approved", decision: "approve", approved: true });
  assert.equal(exitPlanResponse("revise", "need more detail").feedback, "need more detail");
});

test("parses MCP elicitation forms", () => {
  const parsed = parseElicitRequest({
    message: "Token required",
    requestedSchema: {
      type: "object",
      properties: { token: { type: "string", title: "Token" } },
      required: ["token"],
    },
  });
  assert.equal(parsed?.fields[0]?.name, "token");
  assert.equal(parsed?.fields[0]?.required, true);
  assert.deepEqual(elicitResponse("accept", { token: "abc" }), { action: "accept", content: { token: "abc" } });
  assert.deepEqual(elicitResponse("decline"), { action: "decline" });
});
