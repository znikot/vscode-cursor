import assert from "node:assert/strict";
import test from "node:test";
import {
  acpArgsForBackend,
  classifyBackend,
  commandsFromInitialize,
  displayModeName,
  loginCommand,
  resolveAdvertisedModeId,
  withTrustArgs,
} from "../src/agentBackend.ts";

test("classifies Grok and legacy CLI versions instead of the file name", () => {
  assert.equal(classifyBackend("grok 2.0.25 (d45bc0d81417)", "/Users/me/.local/bin/cursor-agent"), "grok");
  assert.equal(classifyBackend("2026.12.04-3564be9\n", "cursor-agent"), "cursor");
  assert.equal(classifyBackend("", "/opt/grok"), "grok");
  assert.equal(classifyBackend("", "cursor-agent"), "cursor");
});

test("default ACP args follow the detected backend", () => {
  assert.deepEqual(acpArgsForBackend("grok", ["acp"]), ["agent", "stdio"]);
  assert.deepEqual(acpArgsForBackend("cursor", ["acp"]), ["acp"]);
  assert.deepEqual(acpArgsForBackend("grok", ["--debug", "agent", "stdio"]), ["--debug", "agent", "stdio"]);
});

test("Grok trust flag is placed before agent stdio", () => {
  assert.deepEqual(withTrustArgs("grok", ["agent", "stdio"], true), ["--trust", "agent", "stdio"]);
  assert.deepEqual(withTrustArgs("cursor", ["acp"], true), ["acp", "--trust"]);
  assert.deepEqual(withTrustArgs("grok", ["agent", "stdio"], false), ["agent", "stdio"]);
});

test("login commands and mode aliases match each backend", () => {
  assert.equal(loginCommand("grok"), "grok login");
  assert.equal(loginCommand("cursor"), "cursor-agent login");
  assert.equal(resolveAdvertisedModeId("agent", [{ id: "default" }, { id: "plan" }]), "default");
  assert.equal(resolveAdvertisedModeId("agent", [{ id: "agent" }]), "agent");
  assert.equal(displayModeName({ id: "default", name: "default" }), "Agent");
});

test("reads slash commands from initialize metadata", () => {
  const commands = commandsFromInitialize({
    _meta: { availableCommands: [{ name: "/compact", description: "Compress" }, { name: "" }] },
  });
  assert.deepEqual(commands, [{ name: "compact", description: "Compress" }]);
});
