/**
 * Cursor plan quota via cursor.com APIs (same approach as Orca's cursor-fetcher).
 * Reads the existing CLI / keychain session — no separate login.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SessionUsage } from "../chat/protocol.ts";

const execFileAsync = promisify(execFile);

const DASHBOARD_ORIGIN = "https://cursor.com";
const USAGE_SUMMARY_URL = `${DASHBOARD_ORIGIN}/api/usage-summary`;
const CURRENT_PERIOD_USAGE_URL = `${DASHBOARD_ORIGIN}/api/dashboard/get-current-period-usage`;
const SUB_MONTHLY_PERIOD_MINUTES = 27 * 24 * 60;

const KEYCHAIN_SERVICE = "cursor-access-token";
const KEYCHAIN_ACCOUNT = "cursor-user";

export type PlanUsageResult =
  | { status: "ok"; usage: SessionUsage }
  | { status: "missing"; message: string }
  | { status: "error"; message: string };

type CursorSessionToken = { raw: string; subject: string; expiresAtMs: number | null };

type CursorPool = {
  enabled?: unknown;
  used?: unknown;
  limit?: unknown;
  totalPercentUsed?: unknown;
  autoPercentUsed?: unknown;
  apiPercentUsed?: unknown;
};

function cursorConfigRoot(): string {
  if (process.platform === "darwin") {
    return join(homedir(), ".cursor");
  }
  if (process.platform === "win32") {
    const root = process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming");
    return join(root, "Cursor");
  }
  const root = process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(root, "cursor");
}

function decodeJwtPayload(token: string): { sub?: unknown; exp?: unknown } | null {
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) {
    return null;
  }
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as { sub?: unknown; exp?: unknown };
  } catch {
    return null;
  }
}

function parseSessionToken(raw: string): CursorSessionToken | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const payload = decodeJwtPayload(trimmed);
  const subject = payload?.sub;
  if (typeof subject !== "string" || !subject.trim()) {
    return null;
  }
  const exp = payload?.exp;
  return {
    raw: trimmed,
    subject: subject.trim(),
    expiresAtMs: typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : null,
  };
}

function sessionCookie(token: CursorSessionToken): string {
  return `WorkosCursorSessionToken=${encodeURIComponent(token.subject)}%3A%3A${token.raw}`;
}

function isExpired(token: CursorSessionToken, nowMs = Date.now()): boolean {
  return token.expiresAtMs !== null && token.expiresAtMs <= nowMs;
}

async function readKeychainToken(): Promise<string | undefined> {
  if (process.platform !== "darwin") {
    return undefined;
  }
  try {
    const { stdout } = await execFileAsync("security", [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      KEYCHAIN_ACCOUNT,
      "-w",
    ]);
    const token = stdout.trim();
    return token.length > 0 ? token : undefined;
  } catch {
    return undefined;
  }
}

function readAuthFileToken(): string | undefined {
  const authPath = join(cursorConfigRoot(), "auth.json");
  if (!existsSync(authPath)) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(readFileSync(authPath, "utf8")) as {
      accessToken?: unknown;
      storedIn?: unknown;
    };
    if (typeof parsed.accessToken === "string" && parsed.accessToken.length > 0) {
      return parsed.accessToken;
    }
    if (parsed.storedIn === "os-secret-store") {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function readCursorSessionToken(): Promise<CursorSessionToken | null> {
  const fromKeychain = await readKeychainToken();
  const raw = fromKeychain ?? readAuthFileToken();
  if (!raw) {
    return null;
  }
  return parseSessionToken(raw);
}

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

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return parseTimestampMs(Number(trimmed));
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function poolPercent(pool: CursorPool | null | undefined, field: keyof CursorPool): number | null {
  if (!pool) {
    return null;
  }
  const used = finiteNumber(pool.used);
  const limit = finiteNumber(pool.limit);
  if (used !== null && limit !== null && limit > 0) {
    return clampPercent((used / limit) * 100);
  }
  return finiteNumber(pool[field]);
}

function preferEnabledPool(
  primary: CursorPool | null | undefined,
  fallback: CursorPool | null | undefined,
): CursorPool | null | undefined {
  return primary?.enabled === false && fallback?.enabled === true ? fallback : (primary ?? fallback);
}

function windowMinutes(startMs: number | null, endMs: number | null): number {
  if (startMs === null || endMs === null || endMs <= startMs) {
    return 43_200;
  }
  return Math.max(1, Math.round((endMs - startMs) / 60_000));
}

export type MappedPlanUsage = {
  percent: number;
  planPools: { name: string; percent: number }[];
  planType: string | null;
  isUnlimited: boolean;
  periodMinutes: number;
};

export function mapUsageSummaryBody(data: unknown): MappedPlanUsage | null {
  if (!data || typeof data !== "object") {
    return null;
  }
  const summary = data as {
    billingCycleStart?: unknown;
    billingCycleEnd?: unknown;
    membershipType?: unknown;
    isUnlimited?: unknown;
    individualUsage?: {
      plan?: CursorPool | null;
      overall?: CursorPool | null;
      onDemand?: CursorPool | null;
    } | null;
  };
  const startMs = parseTimestampMs(summary.billingCycleStart);
  const endMs = parseTimestampMs(summary.billingCycleEnd);
  const periodMinutes = windowMinutes(startMs, endMs);
  const plan = preferEnabledPool(summary.individualUsage?.plan, summary.individualUsage?.overall);
  const planEnabled = plan?.enabled !== false;
  const planPools: { name: string; percent: number }[] = [];

  const cursorModels = planEnabled ? finiteNumber(plan?.autoPercentUsed) : null;
  if (cursorModels !== null) {
    planPools.push({ name: "Cursor 模型", percent: clampPercent(cursorModels) });
  }
  const otherModels = planEnabled ? finiteNumber(plan?.apiPercentUsed) : null;
  if (otherModels !== null) {
    planPools.push({ name: "其他模型", percent: clampPercent(otherModels) });
  }
  const onDemand = summary.individualUsage?.onDemand;
  const onDemandPercent =
    onDemand?.enabled === true ? poolPercent(onDemand, "totalPercentUsed") : null;
  if (onDemandPercent !== null) {
    planPools.push({ name: "按需", percent: clampPercent(onDemandPercent) });
  }

  const planPercent = planEnabled
    ? (finiteNumber(plan?.totalPercentUsed) ?? poolPercent(plan, "totalPercentUsed"))
    : null;
  if (summary.isUnlimited === true) {
    return {
      percent: 0,
      planPools,
      planType: typeof summary.membershipType === "string" ? summary.membershipType : null,
      isUnlimited: true,
      periodMinutes,
    };
  }
  if (planPercent === null) {
    return planPools.length > 0
      ? {
          percent: Math.max(...planPools.map((p) => p.percent)),
          planPools,
          planType: typeof summary.membershipType === "string" ? summary.membershipType : null,
          isUnlimited: false,
          periodMinutes,
        }
      : null;
  }
  return {
    percent: clampPercent(planPercent),
    planPools,
    planType: typeof summary.membershipType === "string" ? summary.membershipType : null,
    isUnlimited: false,
    periodMinutes,
  };
}

export function mapCurrentPeriodBody(data: unknown): MappedPlanUsage | null {
  if (!data || typeof data !== "object") {
    return null;
  }
  const body = data as {
    billingCycleStart?: unknown;
    billingCycleEnd?: unknown;
    planUsage?: CursorPool;
  };
  const startMs = parseTimestampMs(body.billingCycleStart);
  const endMs = parseTimestampMs(body.billingCycleEnd);
  if (startMs === null || endMs === null || endMs <= startMs) {
    return null;
  }
  return mapUsageSummaryBody({
    billingCycleStart: startMs,
    billingCycleEnd: endMs,
    individualUsage: { plan: body.planUsage },
  });
}

function toSessionUsage(mapped: MappedPlanUsage): SessionUsage {
  const pct = mapped.isUnlimited ? 0 : mapped.percent;
  return {
    used: pct,
    size: 100,
    kind: "plan",
    planPools: mapped.planPools,
    ...(mapped.isUnlimited ? { planUnlimited: true } : {}),
  };
}

async function dashboardFetch(
  token: CursorSessionToken,
  url: string,
  method: "GET" | "POST",
): Promise<{ ok: true; data: unknown } | { ok: false; status: number }> {
  const response = await fetch(url, {
    method,
    redirect: "manual",
    headers: {
      Cookie: sessionCookie(token),
      Accept: "application/json",
      Origin: DASHBOARD_ORIGIN,
      Referer: `${DASHBOARD_ORIGIN}/dashboard`,
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    body: method === "POST" ? "{}" : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) {
    return { ok: false, status: response.status };
  }
  if (!response.ok) {
    return { ok: false, status: response.status };
  }
  try {
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false, status: response.status };
  }
}

export async function fetchCursorPlanUsage(): Promise<PlanUsageResult> {
  const token = await readCursorSessionToken();
  if (!token) {
    return {
      status: "missing",
      message: "未检测到 Cursor 登录（运行 cursor-agent login 或在 Cursor IDE 中登录）",
    };
  }
  if (isExpired(token)) {
    return { status: "error", message: "Cursor 登录已过期，请重新运行 cursor-agent login" };
  }

  const summaryResponse = await dashboardFetch(token, USAGE_SUMMARY_URL, "GET");
  if (!summaryResponse.ok) {
    const hint =
      summaryResponse.status === 401
        ? "Cursor 登录已过期，请重新运行 cursor-agent login"
        : `无法读取套餐用量 (HTTP ${summaryResponse.status})`;
    return { status: "error", message: hint };
  }

  const mapped = mapUsageSummaryBody(summaryResponse.data);
  if (!mapped) {
    return { status: "error", message: "Cursor 用量响应无法解析" };
  }

  const unified = mapped.planType?.startsWith("unified_") === true;
  const planPoolsIdle =
    !mapped.isUnlimited &&
    mapped.planPools.length > 0 &&
    mapped.planPools.every((pool) => pool.percent === 0);

  if (unified || planPoolsIdle) {
    const currentResponse = await dashboardFetch(token, CURRENT_PERIOD_USAGE_URL, "POST");
    if (currentResponse.ok) {
      const current = mapCurrentPeriodBody(currentResponse.data);
      if (current && (unified || current.periodMinutes < SUB_MONTHLY_PERIOD_MINUTES)) {
        return { status: "ok", usage: toSessionUsage(current) };
      }
    } else if (unified && currentResponse.status !== 404 && currentResponse.status !== 405) {
      return {
        status: "error",
        message: `无法读取当前周期用量 (HTTP ${currentResponse.status})`,
      };
    }
  }

  if (mapped.isUnlimited) {
    return {
      status: "ok",
      usage: {
        used: 0,
        size: 100,
        kind: "plan",
        planUnlimited: true,
        planPools: mapped.planPools,
      },
    };
  }

  return { status: "ok", usage: toSessionUsage(mapped) };
}