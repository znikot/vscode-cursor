import { finalizeMarkdownHtml, parseMarkdownHtml } from "./markdown.ts";
import { extractMathToPlaceholders, restoreMathPlaceholders } from "./markdownMath.ts";
import { linkifyMentions } from "./linkifyMentions.ts";
import { highlightCodeForPath } from "./highlight.ts";
import { planMermaidInitializeConfig } from "./planMermaidConfig.ts";
import { enhanceMermaidDiagrams } from "./planMermaidChrome.ts";

const PLAN_MARKDOWN_OPTIONS = { allowTaskListInputs: true } as const;

export function renderPlanMarkdownHtml(text: string): string {
  const { text: source, renders } = extractMathToPlaceholders(linkifyMentions(text));
  let html = parseMarkdownHtml(source);
  if (renders.length > 0) {
    html = restoreMathPlaceholders(html, renders);
  }
  html = finalizeMarkdownHtml(html, PLAN_MARKDOWN_OPTIONS);
  html = transformMermaidInHtml(html);
  html = highlightMarkdownCodeInHtml(html);
  return html;
}

/** Syntax-highlight fenced code blocks (except mermaid, handled separately). */
export function highlightMarkdownCodeInHtml(html: string): string {
  if (!html.includes("<code")) {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const code of template.content.querySelectorAll("pre > code")) {
    const langClass = [...code.classList].find((c) => c.startsWith("language-"));
    const lang = langClass?.slice("language-".length) ?? "";
    if (!lang || lang === "mermaid" || lang === "math" || lang === "latex") {
      continue;
    }
    const source = code.textContent ?? "";
    code.innerHTML = highlightCodeForPath(source, `file.${lang}`);
    code.classList.add("hljs");
  }
  return template.innerHTML;
}

export function transformMermaidInHtml(html: string): string {
  if (!html.includes("language-mermaid")) {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const code of template.content.querySelectorAll("pre > code.language-mermaid")) {
    const pre = code.parentElement;
    if (!pre) {
      continue;
    }
    const div = document.createElement("div");
    div.className = "mermaid";
    div.textContent = (code.textContent ?? "").trim();
    pre.replaceWith(div);
  }
  return template.innerHTML;
}

export async function hydratePlanMarkdown(container: HTMLElement): Promise<void> {
  const nodes = container.querySelectorAll<HTMLElement>(".mermaid");
  if (nodes.length === 0) {
    return;
  }
  const mermaid = await import("mermaid");
  mermaid.default.initialize(planMermaidInitializeConfig());
  try {
    await mermaid.default.run({ nodes, suppressErrors: false });
    enhanceMermaidDiagrams(container);
  } catch {
    for (const node of nodes) {
      if (node.querySelector("svg")) {
        continue;
      }
      node.classList.add("mermaid-error");
    }
  }
}