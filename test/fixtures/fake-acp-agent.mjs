#!/usr/bin/env node
/**
 * Minimal ACP agent used by the integration tests. Speaks the same
 * newline-delimited JSON-RPC dialect as `cursor-agent acp`, and writes every
 * prompt payload to $FAKE_ACP_LOG so tests can assert what reached the agent.
 */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const pending = new Map();
let nextId = 1;

const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });

const update = (sessionId, update) => send({ method: "session/update", params: { sessionId, update } });

let sessionCounter = 0;
let cancelled = false;
let activePrompt = null;
let listedSessions = [
  { sessionId: "session-1", cwd: process.cwd(), title: "File And Shell", updatedAt: "2026-12-07T03:16:58.320Z" },
];

async function runPrompt(sessionId, promptId, prompt) {
  cancelled = false;
  activePrompt = promptId;
  const log = process.env.FAKE_ACP_LOG;
  if (log) {
    appendFileSync(log, `${JSON.stringify({ sessionId, prompt })}\n`);
  }
  const finished = () => cancelled || activePrompt !== promptId;
  const finish = (stopReason) => {
    if (activePrompt !== promptId) {
      send({ id: promptId, result: { stopReason: "cancelled" } });
      return;
    }
    activePrompt = null;
    send({ id: promptId, result: { stopReason } });
  };

  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Considering the request." } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (finished()) return finish("cancelled");

  update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "Read src/a.ts",
    kind: "read",
    status: "pending",
    rawInput: { path: "/tmp/ws/src/a.ts" },
    locations: [{ path: "/tmp/ws/src/a.ts" }],
  });
  update(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "completed",
    rawOutput: { content: "export const a = 1;" },
    locations: [{ path: "/tmp/ws/src/a.ts", line: 3 }],
  });

  const decision = await request("session/request_permission", {
    sessionId,
    toolCall: { toolCallId: "t2", title: "Edit src/a.ts", kind: "edit", status: "pending" },
    options: [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "Reject", kind: "reject_once" },
    ],
  });
  if (finished() || decision?.outcome?.outcome === "cancelled") return finish("cancelled");
  if (decision?.outcome?.optionId === "reject-once") {
    update(sessionId, {
      sessionUpdate: "notice",
      severity: "warning",
      message: "Edit rejected by user",
    });
    return finish("end_turn");
  }

  update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: "t2",
    title: "Edit src/a.ts",
    kind: "edit",
    status: "in_progress",
    content: [{ type: "diff", path: "/tmp/ws/src/a.ts", oldText: "export const a = 1;", newText: "export const a = 2;" }],
  });
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed" });

  for (const chunk of ["Hello", " from", " the fake", " agent."]) {
    if (finished()) return finish("cancelled");
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } });
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  update(sessionId, { sessionUpdate: "usage_update", used: 12_000, size: 200_000 });
  finish("end_turn");
}

const handler = {
  initialize: () => ({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true, embeddedContext: false },
      sessionCapabilities: { list: {}, delete: {} },
    },
    authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
  }),
  authenticate: () => ({}),
  "session/new": () => {
    sessionCounter += 1;
    return {
      sessionId: `session-${sessionCounter}`,
      modes: {
        currentModeId: "agent",
        availableModes: [
          { id: "agent", name: "Agent" },
          { id: "plan", name: "Plan" },
          { id: "ask", name: "Ask" },
        ],
      },
      models: {
        currentModelId: "gpt-5[fast=false]",
        availableModels: [
          { modelId: "default[]", name: "Auto" },
          { modelId: "gpt-5[fast=false]", name: "gpt-5" },
          { modelId: "gpt-5[fast=true]", name: "gpt-5 Fast" },
        ],
      },
    };
  },
  "session/load": (params) => {
    update(params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "previous question" } });
    update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "previous answer" } });
    return {};
  },
  "session/list": () => ({
    sessions: listedSessions,
  }),
  "session/delete": (params) => {
    listedSessions = listedSessions.filter((session) => session.sessionId !== params.sessionId);
    return {};
  },
  "session/set_mode": (params) => {
    update(params.sessionId, { sessionUpdate: "current_mode_update", currentModeId: params.modeId });
    return {};
  },
  "session/set_model": () => ({}),
  "session/set_config_option": (params) => {
    if (params?.configId === "fast") {
      return {
        configOptions: [{ id: "fast", name: "Fast", type: "boolean", currentValue: params.value === "true" }],
      };
    }
    return { configOptions: [] };
  },
  "session/cancel": () => {
    // Leave the prompt RPC open until runPrompt observes the cancellation.
    // Completing it here lets a follow-up start while the old permission
    // request is still waiting, and that request would consume the next answer.
    cancelled = true;
    return undefined;
  },
  "session/prompt": (params) => {
    const id = params.__promptId;
    void runPrompt(params.sessionId, id, params.prompt);
    return undefined;
  },
};

const readline = createInterface({ input: process.stdin });
readline.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method && message.id !== undefined) {
    if (message.method === "session/prompt") {
      // Respond asynchronously: stash the request id for runPrompt.
      message.params.__promptId = message.id;
    }
    const reply = handler[message.method];
    if (!reply) {
      send({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
      return;
    }
    const result = reply(message.params);
    if (message.method !== "session/prompt") {
      if (result !== undefined) send({ id: message.id, result });
    }
    return;
  }
  if (message.id !== undefined && pending.has(message.id)) {
    const { resolve } = pending.get(message.id);
    pending.delete(message.id);
    resolve(message.result ?? message.error);
    return;
  }
  if (message.method && message.id === undefined) {
    const reply = handler[message.method];
    if (reply) reply(message.params);
  }
});
