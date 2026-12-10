import assert from "node:assert/strict";
import test from "node:test";
import { mapCurrentPeriodBody, mapUsageSummaryBody } from "../src/cursor/planUsage.ts";

test("maps usage-summary pools like Orca", () => {
  const mapped = mapUsageSummaryBody({
    billingCycleStart: "2026-01-01T00:00:00.000Z",
    billingCycleEnd: "2026-02-01T00:00:00.000Z",
    membershipType: "pro",
    individualUsage: {
      plan: {
        enabled: true,
        autoPercentUsed: 12,
        apiPercentUsed: 8,
        totalPercentUsed: 15,
      },
    },
  });
  assert.ok(mapped);
  assert.equal(mapped!.percent, 15);
  assert.equal(mapped!.planPools.length, 2);
  assert.equal(mapped!.planPools[0]!.name, "Cursor 模型");
  assert.equal(mapped!.planPools[0]!.percent, 12);
});

test("maps current-period usage body", () => {
  const mapped = mapCurrentPeriodBody({
    billingCycleStart: 1_764_000_000_000,
    billingCycleEnd: 1_764_604_800_000,
    planUsage: { autoPercentUsed: 3, apiPercentUsed: 1, totalPercentUsed: 3 },
  });
  assert.ok(mapped);
  assert.equal(mapped!.percent, 3);
  assert.ok(mapped!.periodMinutes < 27 * 24 * 60);
});