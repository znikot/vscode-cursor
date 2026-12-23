import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as esbuild from "esbuild";
import {
  createStubState,
  createVscodeStub,
  installVscodeStub,
  requireFromTest,
} from "./helpers/vscodeStub.ts";

const state = createStubState({});
const vscodeStub = createVscodeStub(state);
installVscodeStub(vscodeStub);

const bundled = path.join(mkdtempSync(path.join(tmpdir(), "cursor-agent-open-bundle-")), "openWorkspaceFile.cjs");
await esbuild.build({
  entryPoints: [path.join(process.cwd(), "src", "chat", "openWorkspaceFile.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: bundled,
  external: ["vscode"],
  logLevel: "silent",
});

const { openWorkspaceFile } = requireFromTest(bundled) as {
  openWorkspaceFile: (uri: { fsPath: string }, line?: number, endLine?: number) => Promise<void>;
};

test("openWorkspaceFile uses vscode.open so the default editor association is kept", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cursor-agent-open-"));
  const filePath = path.join(dir, "CHANGELOG.md");
  writeFileSync(filePath, "# Changelog\n");
  state.executedCommands.length = 0;
  state.activeEditor = undefined;

  await openWorkspaceFile(vscodeStub.Uri.file(filePath));

  const opened = state.executedCommands.find((entry) => entry.id === "vscode.open");
  assert.ok(opened, "existing files should open through vscode.open");
  assert.equal((opened!.args[0] as { fsPath: string }).fsPath, filePath);
  assert.deepEqual(opened!.args[1], { preview: false, viewColumn: -1 });
});

// AI-assisted: line jumps still select the range when the default editor is a text editor
test("openWorkspaceFile reveals a line range in the active text editor", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cursor-agent-open-line-"));
  const filePath = path.join(dir, "notes.md");
  writeFileSync(filePath, "one\ntwo\nthree\n");
  const uri = vscodeStub.Uri.file(filePath);
  const revealed: unknown[] = [];
  state.executedCommands.length = 0;
  state.activeEditor = {
    document: { uri },
    selection: undefined,
    revealRange(range: unknown) {
      revealed.push(range);
    },
  };

  await openWorkspaceFile(uri, 2, 3);

  const opened = state.executedCommands.find((entry) => entry.id === "vscode.open");
  assert.ok(opened, "line opens should still use vscode.open");
  const options = opened!.args[1] as { selection?: { start: { line: number }; end: { line: number } } };
  assert.equal(options.selection?.start.line, 1);
  assert.equal(options.selection?.end.line, 2);
  assert.equal(revealed.length, 1);
  assert.equal(state.activeEditor.selection.start.line, 1);
  assert.equal(state.activeEditor.selection.end.line, 2);
});
