import assert from "node:assert/strict";
import test from "node:test";
import { findExecutable, resolveAgentLaunch } from "../src/agentLaunch.ts";

const bins = new Set(["/opt/bin/grok", "/opt/bin/cursor-agent", "/legacy/cursor-agent"]);

const deps = {
  env: { PATH: "/opt/bin" },
  home: "/home/me",
  fileExists: (path: string) => bins.has(path),
  readVersion: async (executable: string) => {
    if (executable.endsWith("/grok") || executable === "/opt/bin/cursor-agent") {
      return "grok 2.0.25";
    }
    if (executable === "/legacy/cursor-agent") {
      return "2026.12.04-3564be9";
    }
    return undefined;
  },
};

test("default settings prefer grok and start agent stdio", async () => {
  const launch = await resolveAgentLaunch(
    { executable: "cursor-agent", acpArgs: ["acp"], trustWorkspace: true },
    deps,
  );
  assert.equal(launch.backend, "grok");
  assert.equal(launch.executable, "/opt/bin/grok");
  assert.deepEqual(launch.args, ["--trust", "agent", "stdio"]);
});

test("cursor-agent that reports a Grok version is treated as Grok", async () => {
  const launch = await resolveAgentLaunch(
    { executable: "/opt/bin/cursor-agent", acpArgs: ["acp"], trustWorkspace: false },
    { ...deps, fileExists: (path) => path === "/opt/bin/cursor-agent" },
  );
  assert.equal(launch.backend, "grok");
  assert.deepEqual(launch.args, ["agent", "stdio"]);
});

test("an explicit legacy executable keeps acp", async () => {
  const launch = await resolveAgentLaunch(
    { executable: "/legacy/cursor-agent", acpArgs: ["acp"], trustWorkspace: true },
    deps,
  );
  assert.equal(launch.backend, "cursor");
  assert.deepEqual(launch.args, ["acp", "--trust"]);
});

test("custom acp args are not rewritten", async () => {
  const launch = await resolveAgentLaunch(
    { executable: "cursor-agent", acpArgs: ["fake-agent.mjs"], trustWorkspace: false },
    deps,
  );
  assert.equal(launch.executable, "/opt/bin/cursor-agent");
  assert.deepEqual(launch.acpArgs, ["fake-agent.mjs"]);
});

test("findExecutable searches PATH", () => {
  assert.equal(findExecutable("grok", deps), "/opt/bin/grok");
  assert.equal(findExecutable("missing", deps), undefined);
});
