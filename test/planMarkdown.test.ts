import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("transformMermaidInHtml extracts mermaid code blocks", async () => {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
  globalThis.document = dom.window.document;

  const { transformMermaidInHtml } = await import("../src/webview/planMarkdown.ts");
  const html = transformMermaidInHtml(`<pre><code class="language-mermaid">flowchart LR
  A --> B
</code></pre>`);
  assert.ok(html.includes('class="mermaid"'), "mermaid block extracted");
  assert.ok(!html.includes("language-mermaid"), "raw mermaid code block removed");
  assert.match(html, /A --> B/);
});