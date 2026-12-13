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
  insertMentionToken,
  placeCaretAfter,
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