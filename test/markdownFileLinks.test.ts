import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

function installDom(): void {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
}

test("parseMarkdownFileLinkHref reads #file= query links", async () => {
  const { parseMarkdownFileLinkHref } = await import("../src/webview/markdownFileLinks.ts");
  assert.deepEqual(parseMarkdownFileLinkHref("#file=file=src%2Fa.ts&line=3&endLine=5"), {
    path: "src/a.ts",
    line: 3,
    endLine: 5,
  });
});

test("parseMarkdownFileLinkHref reads relative markdown paths", async () => {
  const { parseMarkdownFileLinkHref } = await import("../src/webview/markdownFileLinks.ts");
  assert.deepEqual(parseMarkdownFileLinkHref("internal/notify/emit.go"), {
    path: "internal/notify/emit.go",
  });
  assert.deepEqual(parseMarkdownFileLinkHref("pkg/foo.ts:12-20"), {
    path: "pkg/foo.ts",
    line: 12,
    endLine: 20,
  });
  assert.deepEqual(parseMarkdownFileLinkHref("pkg/foo.ts#L10-L12"), {
    path: "pkg/foo.ts",
    line: 10,
    endLine: 12,
  });
});

test("rewriteWorkspaceFileLinksInHtml normalizes file anchors", async () => {
  installDom();
  const { rewriteWorkspaceFileLinksInHtml } = await import("../src/webview/markdownFileLinks.ts");
  const html = rewriteWorkspaceFileLinksInHtml(
    `<p><a href="internal/notify/emit.go">emit</a></p>`,
  );
  assert.match(html, /href="#file=file=/);
  assert.ok(html.includes("emit.go"), "path preserved in query");
});