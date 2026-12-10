import assert from "node:assert/strict";
import test from "node:test";
import * as path from "node:path";
import * as os from "node:os";
import {
  readPersistedSessionSnapshot,
  SNAPSHOT_FORMAT_VERSION,
  writePersistedSessionSnapshot,
  deletePersistedSessionSnapshot,
  type SessionSnapshot,
} from "../src/chat/sessionHistoryStore.ts";

function mockContext(storageRoot: string) {
  return {
    globalStorageUri: { fsPath: storageRoot },
  };
}

const sample: SessionSnapshot = {
  items: [{ kind: "user", id: "u1", text: "hi", contexts: [], at: 1 }],
  contexts: [],
  title: "hi",
  mode: "agent",
  modes: [{ id: "agent", name: "Agent" }],
  model: "m1",
  models: [{ modelId: "m1", name: "M" }],
  fast: undefined,
  usage: undefined,
  configOptions: [],
  availableCommands: [],
};

test("sessionHistoryStore round-trips a snapshot", async () => {
  const root = path.join(os.tmpdir(), `vscode-cursor-history-${Date.now()}`);
  const context = mockContext(root);
  const workspaceKey = "file:///repo";
  const sessionId = "session-abc";

  await writePersistedSessionSnapshot(context, workspaceKey, sessionId, sample);
  const loaded = await readPersistedSessionSnapshot(context, workspaceKey, sessionId);
  assert.ok(loaded);
  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0]?.kind === "user" && loaded.items[0].text, "hi");

  await deletePersistedSessionSnapshot(context, workspaceKey, sessionId);
  const gone = await readPersistedSessionSnapshot(context, workspaceKey, sessionId);
  assert.equal(gone, undefined);

  assert.equal(SNAPSHOT_FORMAT_VERSION, 1);
});