import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

function installDom(): void {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
}

test("transformMermaidInHtml extracts mermaid code blocks", async () => {
  installDom();

  const { transformMermaidInHtml } = await import("../src/webview/planMarkdown.ts");
  const html = transformMermaidInHtml(`<pre><code class="language-mermaid">flowchart LR
  A --> B
</code></pre>`);
  assert.ok(html.includes('class="mermaid"'), "mermaid block extracted");
  assert.ok(!html.includes("language-mermaid"), "raw mermaid code block removed");
  assert.ok(html.includes("A --&gt; B") || html.includes("A --> B"), "mermaid source preserved");
});

test("renderRichMarkdownHtml skips mermaid transform while streaming", async () => {
  installDom();

  const { renderRichMarkdownHtml } = await import("../src/webview/planMarkdown.ts");
  const html = renderRichMarkdownHtml("```mermaid\nflowchart LR\n  A --> B\n```", {
    mermaidTransform: false,
  });
  assert.ok(html.includes("language-mermaid"), "streaming keeps fenced mermaid source");
  assert.ok(!html.includes('class="mermaid"'), "no mermaid host div while streaming");
});

test("renderPlanMarkdownHtml renders display and inline math", async () => {
  installDom();

  const { renderPlanMarkdownHtml } = await import("../src/webview/planMarkdown.ts");
  const formula = String.raw`\text{得分} = \mathrm{clip}\left(100 \times \frac{a}{b},\ 0,\ 100\right)`;
  const html = renderPlanMarkdownHtml(`Inline $x^2$ and block:

\\[
${formula}
\\]`);

  assert.ok(html.includes('class="katex"'), "katex output present");
  assert.ok(html.includes("katex-display"), "display math rendered");
  assert.ok(!html.includes(String.raw`\mathrm{clip}`), "raw LaTeX should not remain for delimited math");
});

test("renderPlanMarkdownHtml keeps GFM task list checkboxes", async () => {
  installDom();

  const { renderPlanMarkdownHtml } = await import("../src/webview/planMarkdown.ts");
  const html = renderPlanMarkdownHtml("- [ ] Open task\n- [x] Done task");
  assert.ok(html.includes('type="checkbox"'), "task checkbox preserved");
  assert.ok(html.includes("checked"), "completed task shows checked");
});

test("highlightMarkdownCodeInHtml highlights fenced code", async () => {
  installDom();

  const { highlightMarkdownCodeInHtml } = await import("../src/webview/planMarkdown.ts");
  const html = highlightMarkdownCodeInHtml(
    `<pre><code class="language-json">{"ok":true}</code></pre>`,
  );
  assert.ok(html.includes("hljs"), "highlight.js classes applied");
  assert.ok(html.includes('"ok"') || html.includes("ok"), "json content preserved");
});