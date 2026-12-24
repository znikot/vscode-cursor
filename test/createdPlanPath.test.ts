import assert from "node:assert/strict";
import test from "node:test";
import {
  choosePlanFileForSession,
  createPlanName,
  isCreatePlanTool,
  planFileBelongsToSession,
  planPathFromCreatePlanOutput,
} from "../src/plans/createdPlanPath.ts";

test("recognizes the Create Plan tool from its title and input", () => {
  assert.equal(isCreatePlanTool({ title: "Create Plan: Mail channel design", kind: "other" }), true);
  assert.equal(
    isCreatePlanTool({
      title: "Tool",
      kind: "other",
      rawInput: { _toolName: "createPlan", name: "Mail channel design" },
    }),
    true,
  );
  assert.equal(
    isCreatePlanTool({
      title: "Create Plan: Mail channel design",
      rawInput: '{\n  "_toolName": "createPlan",\n  "name": "Mail channel design"\n}',
    }),
    true,
  );
});

test("does not treat searches that mention Create Plan as the Create Plan tool", () => {
  assert.equal(
    isCreatePlanTool({
      title: "Create Plan|create_plan|createPlan",
      kind: "search",
      rawInput: { pattern: "Create Plan|create_plan|createPlan" },
    }),
    false,
  );
  assert.equal(isCreatePlanTool({ title: "Execute `rg createPlan`", kind: "execute" }), false);
  assert.equal(isCreatePlanTool({ title: "Read plan.md", kind: "read" }), false);
});

test("reads the plan name from the Create Plan title or input", () => {
  assert.equal(createPlanName({ title: "Create Plan: Mail channel design" }), "Mail channel design");
  assert.equal(
    createPlanName({ title: "Create Plan", rawInput: '{"_toolName":"createPlan","name":"Mail channel design"}' }),
    "Mail channel design",
  );
  assert.equal(createPlanName({ title: "Create Plan" }), undefined);
});

test("extracts the saved plan path from Create Plan output", () => {
  assert.equal(
    planPathFromCreatePlanOutput(
      "Plan saved to file:///Users/kinz/.cursor/plans/Plan%20editor%20default%20open-946b590a.plan.md",
    ),
    "/Users/kinz/.cursor/plans/Plan editor default open-946b590a.plan.md",
  );
  assert.equal(
    planPathFromCreatePlanOutput({
      content: "Plan saved to file:///home/coder/.cursor/plans/Mail%20channel%20design-a173d17a.plan.md",
    }),
    "/home/coder/.cursor/plans/Mail channel design-a173d17a.plan.md",
  );
  assert.equal(
    planPathFromCreatePlanOutput(
      "Plan saved to vscode-remote://ssh-remote%2Bhost/home/coder/.cursor/plans/Mail%20channel%20design-a173d17a.plan.md",
    ),
    "/home/coder/.cursor/plans/Mail channel design-a173d17a.plan.md",
  );
  assert.equal(planPathFromCreatePlanOutput(""), undefined);
  assert.equal(planPathFromCreatePlanOutput(undefined), undefined);
  assert.equal(planPathFromCreatePlanOutput("Plan saved to file:///tmp/notes.md"), undefined);
  assert.equal(
    planPathFromCreatePlanOutput("Plan saved to file:///Users/kinz/.grok/sessions/ws/sess/plan.md"),
    "/Users/kinz/.grok/sessions/ws/sess/plan.md",
  );
});

test("recognizes the Grok CreatePlan tool title", () => {
  assert.equal(isCreatePlanTool({ title: "CreatePlan", kind: "other" }), true);
});

test("matches plan files by the session id suffix", () => {
  const sessionId = "a173d17a-8fcf-4c2b-867b-808abc5ee7ff";
  assert.equal(planFileBelongsToSession("Mail channel design-a173d17a.plan.md", sessionId), true);
  assert.equal(planFileBelongsToSession("/home/coder/.cursor/plans/Mail channel design-A173D17A.plan.md", sessionId), true);
  assert.equal(planFileBelongsToSession("Mail channel design-e215b1a3.plan.md", sessionId), false);
  assert.equal(planFileBelongsToSession("Mail channel design-a173d17a.plan.md", "a173"), false);
});

test("chooses the plan file whose name matches the Create Plan title", () => {
  const sessionId = "946b590a-dd49-406b-81ad-820062bbbee2";
  const files = [
    { path: "/Users/kinz/.cursor/plans/Plan mode parity-946b590a.plan.md", mtimeMs: 20 },
    { path: "/Users/kinz/.cursor/plans/Plan editor default open-946b590a.plan.md", mtimeMs: 10 },
    { path: "/Users/kinz/.cursor/plans/Other-11111111.plan.md", mtimeMs: 30 },
  ];
  assert.equal(
    choosePlanFileForSession(files, sessionId, "Plan mode parity"),
    "/Users/kinz/.cursor/plans/Plan mode parity-946b590a.plan.md",
  );
  assert.equal(
    choosePlanFileForSession(files, sessionId, "Plan editor default open"),
    "/Users/kinz/.cursor/plans/Plan editor default open-946b590a.plan.md",
  );
  assert.equal(choosePlanFileForSession(files, sessionId, "Missing name"), undefined);
  assert.equal(
    choosePlanFileForSession(
      [{ path: "/Users/kinz/.cursor/plans/Plan mode parity-946b590a.plan.md", mtimeMs: 20 }],
      sessionId,
      "Plan editor default open",
    ),
    undefined,
  );
  assert.equal(
    choosePlanFileForSession(files, sessionId),
    "/Users/kinz/.cursor/plans/Plan mode parity-946b590a.plan.md",
  );
  assert.equal(
    choosePlanFileForSession(
      [{ path: "/home/coder/.cursor/plans/Mail channel design-a173d17a.plan.md", mtimeMs: 1 }],
      "a173d17a-8fcf-4c2b-867b-808abc5ee7ff",
      "Mail channel design",
    ),
    "/home/coder/.cursor/plans/Mail channel design-a173d17a.plan.md",
  );
  assert.equal(choosePlanFileForSession(files, "22222222-0000-0000-0000-000000000000", "Plan mode parity"), undefined);
});
