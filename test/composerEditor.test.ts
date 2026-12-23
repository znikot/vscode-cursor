import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM(`<!DOCTYPE html><body><div id="root" contenteditable="true"></div></body>`);
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
globals.Node = dom.window.Node;
globals.Range = dom.window.Range;
globals.HTMLElement = dom.window.HTMLElement;

const {
  COMPOSER_TOKEN_CLASS,
  applyComposerHistory,
  insertMentionToken,
  isComposerRedoKey,
  isComposerUndoKey,
  placeCaretAfter,
  serializeComposerLayout,
} = await import("../src/webview/composerEditor.ts");

const root = dom.window.document.querySelector("#root")!;

test("placeCaretAfter keeps the caret inside a text node for IME", () => {
  root.textContent = "";
  const spacer = dom.window.document.createTextNode(" \u200b");
  root.appendChild(spacer);
  placeCaretAfter(spacer);
  const selection = dom.window.getSelection()!;
  assert.equal(selection.anchorNode, spacer);
  assert.equal(selection.anchorOffset, spacer.length);
});

test("isComposerUndoKey and isComposerRedoKey", () => {
  assert.equal(isComposerUndoKey({ key: "z", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }), true);
  assert.equal(isComposerUndoKey({ key: "z", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }), false);
  assert.equal(isComposerRedoKey({ key: "z", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }), true);
  assert.equal(isComposerRedoKey({ key: "y", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }), true);
});

test("applyComposerHistory delegates to execCommand undo", () => {
  let undoCalled = false;
  dom.window.document.execCommand = ((command: string) => {
    if (command === "undo") {
      undoCalled = true;
      return true;
    }
    return false;
  }) as typeof dom.window.document.execCommand;
  root.textContent = "hello";
  assert.equal(applyComposerHistory(root as HTMLElement, "undo"), true);
  assert.equal(undoCalled, true);
});

test("insertMentionToken leaves the caret inside the trailing spacer text node", () => {
  root.textContent = "";
  const token = dom.window.document.createElement("span");
  token.className = COMPOSER_TOKEN_CLASS;
  token.textContent = "file.ts";
  token.contentEditable = "false";
  const range = dom.window.document.createRange();
  range.selectNodeContents(root);
  insertMentionToken(root, token, range);
  const spacer = token.nextSibling;
  assert.ok(spacer && spacer.nodeType === dom.window.Node.TEXT_NODE);
  const selection = dom.window.getSelection()!;
  assert.equal(selection.anchorNode, spacer);
  assert.equal(selection.anchorOffset, (spacer as Text).length);
});

// AI-assisted: layout keeps @ file chips between the surrounding text
test("serializeComposerLayout keeps inline chips in reading order", () => {
  root.textContent = "";
  root.appendChild(dom.window.document.createTextNode("check "));
  const token = dom.window.document.createElement("span");
  token.className = COMPOSER_TOKEN_CLASS;
  token.dataset.mentionId = "m1";
  token.dataset.kind = "file";
  token.dataset.label = "b.ts";
  token.dataset.detail = "src/b.ts";
  token.dataset.path = "/ws/src/b.ts";
  root.appendChild(token);
  root.appendChild(dom.window.document.createTextNode(" \u200bplease"));

  assert.deepEqual(serializeComposerLayout(root as HTMLElement), [
    { type: "text", text: "check " },
    {
      type: "mention",
      chip: { id: "m1", kind: "file", label: "b.ts", detail: "src/b.ts", path: "/ws/src/b.ts" },
    },
    { type: "text", text: " please" },
  ]);
});
