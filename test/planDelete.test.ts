import assert from "node:assert/strict";
import test from "node:test";
import * as nodeFs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { resolveDeletablePlanPath } from "../src/plans/planDelete.ts";

async function writePlan(filePath: string): Promise<void> {
  await nodeFs.mkdir(path.dirname(filePath), { recursive: true });
  await nodeFs.writeFile(filePath, "---\nname: Demo\n---\n# Demo\n", "utf8");
}

test("resolveDeletablePlanPath accepts workspace and home plan files", async () => {
  const root = await nodeFs.mkdtemp(path.join(os.tmpdir(), "plan-delete-"));
  const workspace = path.join(root, "workspace");
  const homePlans = path.join(root, "home", ".cursor", "plans");
  const grokSessions = path.join(root, "home", ".grok", "sessions");
  const workspacePlan = path.join(workspace, ".cursor", "plans", "demo.plan.md");
  const homePlan = path.join(homePlans, "home.plan.md");
  await writePlan(workspacePlan);
  await writePlan(homePlan);

  const roots = { homePlansDir: homePlans, grokSessionsDir: grokSessions };
  assert.equal(await resolveDeletablePlanPath(workspacePlan, workspace, roots), await nodeFs.realpath(workspacePlan));
  assert.equal(await resolveDeletablePlanPath(homePlan, workspace, roots), await nodeFs.realpath(homePlan));
});

test("resolveDeletablePlanPath accepts a Grok session plan.md and rejects escapes", async () => {
  const root = await nodeFs.mkdtemp(path.join(os.tmpdir(), "plan-delete-grok-"));
  const workspace = path.join(root, "workspace");
  const homePlans = path.join(root, "home", ".cursor", "plans");
  const grokSessions = path.join(root, "home", ".grok", "sessions");
  const grokPlan = path.join(grokSessions, "cwd", "session-1", "plan.md");
  const outside = path.join(root, "outside.plan.md");
  const nested = path.join(workspace, ".cursor", "plans", "nested", "hidden.plan.md");
  await writePlan(grokPlan);
  await writePlan(outside);
  await writePlan(nested);

  const roots = { homePlansDir: homePlans, grokSessionsDir: grokSessions };
  assert.equal(await resolveDeletablePlanPath(grokPlan, workspace, roots), await nodeFs.realpath(grokPlan));
  assert.equal(await resolveDeletablePlanPath(outside, workspace, roots), undefined);
  assert.equal(await resolveDeletablePlanPath(nested, workspace, roots), undefined);
  assert.equal(await resolveDeletablePlanPath(path.join(workspace, "notes.md"), workspace, roots), undefined);
});
