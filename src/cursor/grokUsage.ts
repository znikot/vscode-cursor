/**
 * Grok Build plan usage from `grok usage --json`.
 *
 * AI-assisted: map Grok usedPercent onto the existing plan usage bar.
 * AI-assisted since: 2026-12-24
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SessionUsage } from "../chat/protocol.ts";
import type { PlanUsageResult } from "./planUsage.ts";

const execFileAsync = promisify(execFile);

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function mapGrokUsageBody(data: unknown): SessionUsage | null {
  if (!data || typeof data !== "object") {
    return null;
  }
  const body = data as {
    status?: unknown;
    plan?: unknown;
    usedPercent?: unknown;
    payAsYouGo?: { mode?: unknown } | null;
  };
  if (typeof body.status === "string" && body.status !== "ok") {
    return null;
  }
  const percent = finiteNumber(body.usedPercent);
  if (percent === null) {
    return null;
  }
  const clamped = Math.min(100, Math.max(0, percent));
  const planName = typeof body.plan === "string" && body.plan.trim() ? body.plan.trim() : "Grok";
  return {
    used: clamped,
    size: 100,
    kind: "plan",
    planPools: [{ name: planName, percent: clamped }],
  };
}

export async function fetchGrokPlanUsage(executable: string): Promise<PlanUsageResult> {
  try {
    const { stdout } = await execFileAsync(executable, ["usage", "--json"], {
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return { status: "error", message: "Grok 用量响应无法解析" };
    }
    const usage = mapGrokUsageBody(parsed);
    if (!usage) {
      const status = parsed && typeof parsed === "object" ? (parsed as { status?: unknown }).status : undefined;
      if (status === "missing" || status === "unauthenticated") {
        return { status: "missing", message: "未检测到 Grok 登录（运行 grok login）" };
      }
      return { status: "error", message: "Grok 用量响应无法解析" };
    }
    return { status: "ok", usage };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not found|enoent/i.test(message)) {
      return { status: "missing", message: "未找到 Grok CLI（运行 grok login）" };
    }
    return { status: "error", message: "无法读取 Grok 套餐用量" };
  }
}
